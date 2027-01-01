"""ImageStudioFaceDetailer: Image Studio-owned, lightweight face detailer for WAI / NoobAI / Anima.

Only uses packages already present in the portable ComfyUI environment:
ultralytics (YOLO face detector), OpenCV, NumPy and Torch.

The node detects faces on the FINAL decoded image, crops each face with context,
re-encodes the crop with the *same* VAE, redraws it at low denoise with the same
MODEL and CONDITIONING (so character LoRA / model family stay consistent), then
composites the result back with a feathered mask. No face -> original image.

This file is the source of truth; server/index.js syncs it into
ComfyUI/ComfyUI/custom_nodes/image_studio_face_detailer on startup.
"""
import math
import os
import time
import traceback

import cv2
import numpy as np
import torch
import torch.nn.functional as F
import folder_paths
import nodes
from ultralytics import YOLO

_DETECTORS = {}


def _detector_dir():
    return os.path.join(folder_paths.models_dir, "ultralytics", "bbox")


def _detector_names():
    try:
        names = sorted(f for f in os.listdir(_detector_dir()) if f.lower().endswith(".pt"))
        if names:
            return names
    except Exception:
        pass
    return ["face_yolov8m.pt"]


def _load_detector(name):
    path = os.path.join(_detector_dir(), os.path.basename(str(name)))
    if not os.path.exists(path):
        raise FileNotFoundError(f"face detector not found: {path}")
    mtime = os.path.getmtime(path)
    cached = _DETECTORS.get(path)
    if cached and cached[0] == mtime:
        return cached[1]
    model = YOLO(path)
    _DETECTORS[path] = (mtime, model)
    return model


def _detect_faces(image_tensor, detector_name, conf, max_faces, min_face_px):
    """Return one list of (x1,y1,x2,y2,score) per image in the batch.

    Detection runs on CPU: the model is tiny (~50 MB) and this avoids competing
    with the diffusion model for VRAM. Each batch item is detected separately.
    """
    model = _load_detector(detector_name)
    result = []
    batch = int(image_tensor.shape[0])
    for b in range(batch):
        arr = (image_tensor[b].detach().cpu().float().numpy() * 255.0).clip(0, 255).astype(np.uint8)
        bgr = np.ascontiguousarray(arr[:, :, ::-1])
        preds = model.predict(bgr, conf=float(conf), iou=0.45, classes=[0], device="cpu", max_det=20, verbose=False)
        boxes = []
        for box in preds[0].boxes:
            x1, y1, x2, y2 = [int(round(float(v))) for v in box.xyxy[0]]
            score = float(box.conf[0])
            if x2 - x1 < int(min_face_px) or y2 - y1 < int(min_face_px):
                continue
            boxes.append((x1, y1, x2, y2, score))
        # Main (largest) faces first when max_faces limits the work.
        boxes.sort(key=lambda t: (t[2] - t[0]) * (t[3] - t[1]), reverse=True)
        if int(max_faces) > 0:
            boxes = boxes[:int(max_faces)]
        result.append(boxes)
    return result


def _round8(v):
    return max(64, int(math.ceil(float(v) / 8.0)) * 8)


class ImageStudioFaceDetailer:
    @classmethod
    def INPUT_TYPES(cls):
        try:
            samplers = list(nodes.KSampler.SAMPLERS)
            schedulers = list(nodes.KSampler.SCHEDULERS)
        except Exception:
            samplers = ["euler", "dpmpp_2m", "er_sde"]
            schedulers = ["normal", "karras", "simple"]
        return {
            "required": {
                "image": ("IMAGE",),
                "model": ("MODEL",),
                "vae": ("VAE",),
                "positive": ("CONDITIONING",),
                "negative": ("CONDITIONING",),
                "detector": (_detector_names(),),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xFFFFFFFFFFFFFFFF}),
                "steps": ("INT", {"default": 24, "min": 1, "max": 100, "step": 1}),
                "cfg": ("FLOAT", {"default": 5.2, "min": 0.0, "max": 30.0, "step": 0.1}),
                "sampler_name": (samplers,),
                "scheduler": (schedulers,),
                "denoise": ("FLOAT", {"default": 0.35, "min": 0.01, "max": 1.0, "step": 0.01}),
                "guide_size": ("INT", {"default": 768, "min": 256, "max": 1536, "step": 64}),
                "confidence": ("FLOAT", {"default": 0.45, "min": 0.01, "max": 1.0, "step": 0.01}),
                "max_faces": ("INT", {"default": 4, "min": 0, "max": 20, "step": 1}),
                "context_pad": ("FLOAT", {"default": 0.25, "min": 0.0, "max": 1.0, "step": 0.01}),
                "mask_expand": ("FLOAT", {"default": 0.05, "min": 0.0, "max": 0.5, "step": 0.01}),
                "mask_feather": ("FLOAT", {"default": 0.04, "min": 0.0, "max": 0.3, "step": 0.01}),
                "min_face_px": ("INT", {"default": 24, "min": 8, "max": 512, "step": 8}),
                "sharpen_amount": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 3.0, "step": 0.05}),
                "sharpen_sigma": ("FLOAT", {"default": 1.0, "min": 0.2, "max": 4.0, "step": 0.1}),
            },
            "optional": {
                "upscale_model": ("UPSCALE_MODEL",),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("IMAGE",)
    FUNCTION = "execute"
    CATEGORY = "qq-bridge/detailer"

    def execute(self, image, model, vae, positive, negative, detector, seed, steps, cfg,
                sampler_name, scheduler, denoise, guide_size, confidence, max_faces,
                context_pad, mask_expand, mask_feather, min_face_px,
                sharpen_amount=0.0, sharpen_sigma=1.0, upscale_model=None):
        started = time.time()
        original = image
        final_image = image.clone()
        batch, height, width, _ = final_image.shape

        try:
            per_image = _detect_faces(final_image, detector, confidence, max_faces, min_face_px)
        except Exception as exc:
            print(f"[ImageStudioFaceDetailer] detector failed, returning original image: {type(exc).__name__}: {exc}")
            return (original,)

        counts = [len(b) for b in per_image]
        total = sum(counts)
        if total == 0:
            print(f"[ImageStudioFaceDetailer] images={batch} faces=0 elapsed={time.time() - started:.2f}s (no face, original returned)")
            return (original,)

        clip_encoder = None  # positive/negative conditioning already comes from the workflow CLIP (post character LoRA)
        vae_encoder = nodes.VAEEncode()
        vae_decoder = nodes.VAEDecode()
        sampler = nodes.KSampler()
        upscaler = nodes.NODE_CLASS_MAPPINGS["ImageUpscaleWithModel"]() if upscale_model is not None else None

        repaired = 0
        failed = 0
        try:
            import comfy.model_management as model_management
        except Exception:
            model_management = None

        for b, boxes in enumerate(per_image):
            for face_index, (x1, y1, x2, y2, score) in enumerate(boxes):
                try:
                    if model_management is not None:
                        model_management.throw_exception_if_processing_interrupted()

                    x1, x2 = max(0, x1), min(width, x2)
                    y1, y2 = max(0, y1), min(height, y2)
                    face_w, face_h = x2 - x1, y2 - y1
                    if face_w < 8 or face_h < 8:
                        continue

                    # 1) Context crop around the detected face. The detector box covers the whole face;
                    #    padding gives the model surrounding hair/chin context so the redraw blends in.
                    pad_x = int(round(face_w * float(context_pad)))
                    pad_y = int(round(face_h * float(context_pad)))
                    cx1, cy1 = max(0, x1 - pad_x), max(0, y1 - pad_y)
                    cx2, cy2 = min(width, x2 + pad_x), min(height, y2 + pad_y)
                    crop_w, crop_h = cx2 - cx1, cy2 - cy1
                    if crop_w < 16 or crop_h < 16:
                        continue
                    crop = final_image[b:b + 1, cy1:cy2, cx1:cx2, :]

                    # 2) Never shrink an already larger face; only upscale small faces to guide_size.
                    scale = max(1.0, float(guide_size) / float(max(crop_w, crop_h)))
                    target_w = _round8(crop_w * scale)
                    target_h = _round8(crop_h * scale)
                    crop_nchw = crop.permute(0, 3, 1, 2).float()
                    if upscaler is not None:
                        # Optional pre-upscale with the same pixel-domain upscaler used by hires
                        # (e.g. 4x-UltraSharp): gives the VAE a crisper crop to encode, then resize
                        # to the working guide resolution.
                        upscaled = upscaler.upscale(upscale_model, crop)[0]
                        up_nchw = upscaled.permute(0, 3, 1, 2).float()
                        highres = F.interpolate(up_nchw, size=(target_h, target_w), mode="area")
                    elif target_w != crop_w or target_h != crop_h:
                        highres = F.interpolate(crop_nchw, size=(target_h, target_w), mode="bicubic", align_corners=False, antialias=True)
                    else:
                        highres = crop_nchw
                    highres = highres.clamp(0.0, 1.0).permute(0, 2, 3, 1).contiguous()

                    # 3) Soft mask over the face (+ small expansion), at target crop resolution.
                    mask_np = np.zeros((crop_h, crop_w), dtype=np.float32)
                    ex = int(round(face_w * float(mask_expand)))
                    ey = int(round(face_h * float(mask_expand)))
                    ix1 = max(0, (x1 - ex) - cx1)
                    ix2 = min(crop_w, (x2 + ex) - cx1)
                    iy1 = max(0, (y1 - ey) - cy1)
                    iy2 = min(crop_h, (y2 + ey) - cy1)
                    if ix2 <= ix1 or iy2 <= iy1:
                        continue
                    mask_np[iy1:iy2, ix1:ix2] = 1.0
                    sigma = float(max(crop_w, crop_h)) * float(mask_feather)
                    if sigma > 0.05:
                        mask_np = cv2.GaussianBlur(mask_np, (0, 0), sigmaX=sigma, sigmaY=sigma)
                    mask_t = torch.from_numpy(mask_np).unsqueeze(0).unsqueeze(0)
                    highres_mask = F.interpolate(mask_t, size=(target_h, target_w), mode="bilinear", align_corners=False).squeeze(0)

                    # 4) Same VAE/model/conditioning as the base image; only the small face crop is redrawn.
                    latent = vae_encoder.encode(vae, highres)[0]
                    latent = latent.copy()
                    latent["noise_mask"] = highres_mask.to(device=highres.device, dtype=torch.float32)
                    sampled = sampler.sample(
                        model=model,
                        seed=int(seed),
                        steps=int(steps),
                        cfg=float(cfg),
                        sampler_name=str(sampler_name),
                        scheduler=str(scheduler),
                        positive=positive,
                        negative=negative,
                        latent_image=latent,
                        denoise=float(denoise),
                    )[0]
                    restored = vae_decoder.decode(vae, sampled)[0]
                    restored_nchw = restored.permute(0, 3, 1, 2).float()
                    restored = F.interpolate(restored_nchw, size=(crop_h, crop_w), mode="bicubic", align_corners=False, antialias=True)
                    restored = restored.clamp(0.0, 1.0).permute(0, 2, 3, 1).to(device=final_image.device, dtype=final_image.dtype)
                    if float(sharpen_amount) > 0.0:
                        # Optional unsharp mask to compensate for the VAE round-trip + downsample softening.
                        arr = restored[0].detach().cpu().float().numpy()
                        blurred = cv2.GaussianBlur(arr, (0, 0), sigmaX=float(sharpen_sigma), sigmaY=float(sharpen_sigma))
                        arr = np.clip(arr + float(sharpen_amount) * (arr - blurred), 0.0, 1.0)
                        restored = torch.from_numpy(arr).unsqueeze(0).to(device=final_image.device, dtype=final_image.dtype)

                    # 5) Feathered composite back into the full-resolution image.
                    mask_final = torch.from_numpy(mask_np).unsqueeze(0).unsqueeze(-1).to(device=final_image.device, dtype=final_image.dtype)
                    base_crop = final_image[b:b + 1, cy1:cy2, cx1:cx2, :]
                    final_image[b:b + 1, cy1:cy2, cx1:cx2, :] = restored * mask_final + base_crop * (1.0 - mask_final)
                    repaired += 1
                except Exception as exc:
                    # Cancellation / interrupt must propagate so the bridge can stop cleanly.
                    if type(exc).__name__ in ("InterruptProcessingException", "ProcessingInterrupted"):
                        raise
                    failed += 1
                    print(f"[ImageStudioFaceDetailer] face {face_index} on image {b} failed, kept original crop: {type(exc).__name__}: {exc}")
                    traceback.print_exc()

        print(
            f"[ImageStudioFaceDetailer] images={batch} faces_detected={total} repaired={repaired} failed={failed} "
            f"guide={int(guide_size)} denoise={float(denoise):.2f} steps={int(steps)} sampler={sampler_name}/{scheduler} "
            f"cfg={float(cfg)} elapsed={time.time() - started:.2f}s"
        )
        if repaired == 0:
            return (original,)
        return (final_image,)


NODE_CLASS_MAPPINGS = {"ImageStudioFaceDetailer": ImageStudioFaceDetailer}
NODE_DISPLAY_NAME_MAPPINGS = {"ImageStudioFaceDetailer": "QQ Face Detailer (local redraw)"}
