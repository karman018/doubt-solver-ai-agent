"""
DoubtSolver AI — Local PaddleOCR Worker

Runs 100% locally on CPU via PaddleOCR + OpenCV + NumPy.
Zero cloud vision / external API calls are ever made by this worker.

Modes:
  python paddle_ocr_worker.py --serve          # Persistent stdin/stdout JSON-lines worker
  python paddle_ocr_worker.py <image_path>     # Single-shot CLI inspection
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import re
import sys
import tempfile
import unicodedata
from typing import Any

# Force CPU / disable oneDNN PIR op lowering bug on Windows Python 3.13 + Paddle 3.3
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
os.environ.setdefault("FLAGS_use_mkldnn", "0")
os.environ.setdefault("OMP_NUM_THREADS", "1")

import cv2
import numpy as np
from PIL import Image

_OCR_ENGINE = None

DIAGRAM_CUE_REGEX = re.compile(
    r"\b("
    r"shown in(?: the)? fig(?:ure)?|"
    r"as shown in(?: the)? (?:fig(?:ure)?|diagram|circuit|graph|sketch)|"
    r"from(?: the)? (?:fig(?:ure)?|diagram|graph|circuit)|"
    r"in(?: the)? (?:given|following|adjacent|above|below)\s+(?:fig(?:ure)?|diagram|circuit|graph)|"
    r"refer(?:ring)? to(?: the)? fig(?:ure)?|"
    r"see fig(?:ure)?\.?\s*\d+|"
    r"ray diagram|circuit diagram|free body diagram|fbd|velocity[- ]time graph|v[- ]t graph"
    r")\b",
    re.IGNORECASE,
)


def get_ocr_engine():
    global _OCR_ENGINE
    if _OCR_ENGINE is None:
        from paddleocr import PaddleOCR

        # Silence model loader logs to stderr so stdout remains pure JSON lines
        with contextlib.redirect_stdout(sys.stderr):
            _OCR_ENGINE = PaddleOCR(
                lang="en",
                enable_mkldnn=False,
                use_doc_orientation_classify=False,
                use_doc_unwarping=False,
                use_textline_orientation=False,
            )
    return _OCR_ENGINE


def decode_image_bytes(raw_bytes: bytes) -> np.ndarray:
    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is not None:
        return bgr

    # Fallback via Pillow for formats OpenCV may miss
    with Image.open(io.BytesIO(raw_bytes)) as pil_img:
        rgb = pil_img.convert("RGB")
        return cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2BGR)


def normalize_extracted_line(text: str) -> str:
    cleaned = unicodedata.normalize("NFKC", text or "").strip()
    # Preserve signs and common Physics/Chemistry OCR artifacts cleanly
    cleaned = cleaned.replace("\u2212", "-").replace("\u2013", "-").replace("\u2014", "-")
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned


def compute_blur_score(gray: np.ndarray) -> float:
    if gray.size == 0:
        return 0.0
    lap = cv2.Laplacian(gray, cv2.CV_64F)
    return float(lap.var())


def detect_non_text_diagram(
    bgr: np.ndarray,
    text_boxes: list[list[float]],
    extracted_text: str,
) -> tuple[bool, bool, str | None]:
    """
    Detects whether the image contains non-text graphic/figure geometry and whether
    the extracted question text references a diagram/figure.

    Returns:
      (diagram_detected, requires_diagram_description, warning_message)
    """
    h, w = bgr.shape[:2]
    img_area = max(1, h * w)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

    # Binarize dark ink/lines cleanly
    _, thresh = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)

    # Mask out recognized text regions with padding so text characters aren't counted as diagram lines
    mask = thresh.copy()
    pad = max(6, int(min(h, w) * 0.015))
    for box in text_boxes:
        if len(box) != 4:
            continue
        x1, y1, x2, y2 = [int(v) for v in box]
        cv2.rectangle(
            mask,
            (max(0, x1 - pad), max(0, y1 - pad)),
            (min(w, x2 + pad), min(h, y2 + pad)),
            0,
            -1,
        )

    # Connect nearby strokes slightly so drawn shapes/circuits form coherent contours
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    significant_graphic_area = 0.0
    graphic_components = 0
    for cnt in contours:
        x, y, cw, ch = cv2.boundingRect(cnt)
        rect_area = float(cw * ch)
        # Ignore tiny noise speckles or thin border lines along image edges
        if cw < 24 or ch < 24:
            continue
        if cw > w * 0.96 and ch > h * 0.96:
            continue
        if rect_area / img_area >= 0.015:
            graphic_components += 1
            significant_graphic_area += rect_area

    graphic_ratio = significant_graphic_area / img_area
    cue_match = bool(DIAGRAM_CUE_REGEX.search(extracted_text))
    visual_diagram = (graphic_components >= 1 and graphic_ratio >= 0.045) or graphic_components >= 2

    diagram_detected = visual_diagram or cue_match
    requires_desc = cue_match or (visual_diagram and (graphic_ratio >= 0.055 or len(extracted_text) < 120))

    if requires_desc:
        return (
            True,
            True,
            "This photo includes or references a diagram/figure. Please review the extracted text and describe the diagram details — DoubtSolver will never guess missing diagram details.",
        )

    return (diagram_detected, False, None)


def sort_and_collect_lines(pred_item: Any) -> tuple[list[str], list[float], list[list[float]]]:
    data = pred_item if isinstance(pred_item, dict) else getattr(pred_item, "json", None) or {}
    rec_texts = list(data.get("rec_texts") or [])
    rec_scores = list(data.get("rec_scores") or [])
    rec_boxes = data.get("rec_boxes")
    dt_polys = data.get("dt_polys")

    entries: list[tuple[float, float, str, float, list[float]]] = []
    for idx, raw_text in enumerate(rec_texts):
        cleaned = normalize_extracted_line(str(raw_text))
        if not cleaned:
            continue
        score = float(rec_scores[idx]) if idx < len(rec_scores) else 0.0
        box_xyxy: list[float] = []
        y_center = float(idx * 100)
        x_left = 0.0

        if rec_boxes is not None and idx < len(rec_boxes):
            b = rec_boxes[idx]
            if len(b) == 4:
                x1, y1, x2, y2 = float(b[0]), float(b[1]), float(b[2]), float(b[3])
                box_xyxy = [x1, y1, x2, y2]
                y_center = (y1 + y2) * 0.5
                x_left = x1
        elif dt_polys is not None and idx < len(dt_polys):
            poly = np.array(dt_polys[idx], dtype=np.float32)
            if poly.ndim == 2 and len(poly) >= 4:
                x1, y1 = float(np.min(poly[:, 0])), float(np.min(poly[:, 1]))
                x2, y2 = float(np.max(poly[:, 0])), float(np.max(poly[:, 1]))
                box_xyxy = [x1, y1, x2, y2]
                y_center = (y1 + y2) * 0.5
                x_left = x1

        entries.append((y_center, x_left, cleaned, score, box_xyxy))

    # Group lines on roughly the same vertical row (within 18px) before sorting left-to-right
    entries.sort(key=lambda item: (round(item[0] / 18.0), item[1]))

    lines = [e[2] for e in entries]
    scores = [e[3] for e in entries]
    boxes = [e[4] for e in entries if e[4]]
    return lines, scores, boxes


def analyze_image_bytes(raw_bytes: bytes) -> dict[str, Any]:
    bgr = decode_image_bytes(raw_bytes)
    h, w = bgr.shape[:2]

    # Upscale small/low-res question crops slightly for stronger superscript/sign accuracy
    if max(h, w) < 700 and max(h, w) > 0:
        scale = min(2.0, 900.0 / float(max(h, w)))
        bgr = cv2.resize(bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)

    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    blur_score = compute_blur_score(gray)

    # Check blank/solid image early
    contrast_std = float(np.std(gray)) if gray.size else 0.0
    if contrast_std < 4.0:
        return {
            "status": "unreadable",
            "extractedText": "",
            "confidence": 0.0,
            "lineCount": 0,
            "diagramDetected": False,
            "requiresDiagramDescription": False,
            "blurScore": round(blur_score, 2),
            "provider": "paddleocr_local",
            "cloudVisionUsed": False,
            "warningMessage": "Uploaded photo appears blank or low contrast. Please upload a clearer photo or type your question.",
        }

    engine = get_ocr_engine()
    with contextlib.redirect_stdout(sys.stderr):
        results = engine.predict(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))

    if not results:
        return {
            "status": "unreadable",
            "extractedText": "",
            "confidence": 0.0,
            "lineCount": 0,
            "diagramDetected": False,
            "requiresDiagramDescription": False,
            "blurScore": round(blur_score, 2),
            "provider": "paddleocr_local",
            "cloudVisionUsed": False,
            "warningMessage": "No readable text found in this photo. Please upload a clearer cropped photo or type your question.",
        }

    lines, scores, boxes = sort_and_collect_lines(results[0])
    extracted_text = "\n".join(lines).strip()
    avg_conf = float(sum(scores) / len(scores)) if scores else 0.0

    # Extreme blur or very noisy/empty text should be rejected rather than feeding garbled OCR to the LLM
    alnum_count = len(re.findall(r"[A-Za-z0-9]", extracted_text))
    if (
        not extracted_text
        or alnum_count < 4
        or avg_conf < 0.45
        or (blur_score < 22.0 and avg_conf < 0.78)
    ):
        return {
            "status": "unreadable",
            "extractedText": extracted_text,
            "confidence": round(avg_conf, 4),
            "lineCount": len(lines),
            "diagramDetected": False,
            "requiresDiagramDescription": False,
            "blurScore": round(blur_score, 2),
            "provider": "paddleocr_local",
            "cloudVisionUsed": False,
            "warningMessage": "The photo appears too blurry or unclear to read reliably. Please upload a sharper photo or type your question.",
        }

    diagram_detected, requires_desc, warning_msg = detect_non_text_diagram(
        bgr, boxes, extracted_text
    )

    if requires_desc:
        return {
            "status": "needs_diagram_description",
            "extractedText": extracted_text,
            "confidence": round(avg_conf, 4),
            "lineCount": len(lines),
            "diagramDetected": True,
            "requiresDiagramDescription": True,
            "blurScore": round(blur_score, 2),
            "provider": "paddleocr_local",
            "cloudVisionUsed": False,
            "warningMessage": warning_msg,
        }

    # Surface honest uncertainty notice when confidence is moderate or formulas/subscripts
    # contain patterns commonly misread by OCR (e.g., H2O -> H20, x^2 -> x2, fractions)
    has_non_latin_script = bool(re.search(r"[\u0A80-\u0AFF\u0900-\u097F]", extracted_text))
    suspect_formula = bool(
        re.search(r"\b(H20|CO2|SO4|CH4|NO3)\b|\b[xyz]\d+\b|[\^/_=]", extracted_text)
    )
    review_warning = None
    if has_non_latin_script:
        review_warning = (
            "Gujarati/Devanagari script detected; local English OCR may drop or alter regional script characters. Verify carefully or type directly."
        )
    elif avg_conf < 0.88 or suspect_formula:
        review_warning = (
            "Please verify math symbols, exponents (x² vs x2), chemical subscripts (H₂O vs H20), fractions, signs (+/-), and units in the preview below."
        )

    return {
        "status": "ok",
        "extractedText": extracted_text,
        "confidence": round(avg_conf, 4),
        "lineCount": len(lines),
        "diagramDetected": diagram_detected,
        "requiresDiagramDescription": False,
        "blurScore": round(blur_score, 2),
        "provider": "paddleocr_local",
        "cloudVisionUsed": False,
        **({"warningMessage": review_warning} if review_warning else {}),
    }


def serve_loop() -> int:
    # Ensure UTF-8 I/O on Windows pipes
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = "unknown"
        try:
            req = json.loads(line)
            req_id = str(req.get("id") or "unknown")
            b64_payload = str(req.get("imageBase64") or "")
            raw_bytes = base64.b64decode(b64_payload, validate=False)
            result = analyze_image_bytes(raw_bytes)
            response = {"id": req_id, "ok": True, "result": result}
        except Exception as exc:
            response = {"id": req_id, "ok": False, "error": str(exc)}

        sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    return 0


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--serve":
        return serve_loop()

    if len(sys.argv) < 2:
        sys.stderr.write("Usage: paddle_ocr_worker.py [--serve | <image_path>]\n")
        return 2

    img_path = sys.argv[1]
    with open(img_path, "rb") as fh:
        raw_bytes = fh.read()
    result = analyze_image_bytes(raw_bytes)
    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
