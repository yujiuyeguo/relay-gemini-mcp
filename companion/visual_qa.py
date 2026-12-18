#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Single-person xianxia view classifier using only local OpenCV/numpy/PIL.

Usage: python3 visual_qa.py /path/to/image.jpg
Output: one-line JSON {view, confidence, reasons}.
No filename, hash, or per-image special casing is used.
"""
import json
import os
import sys

import cv2
import numpy as np
from PIL import Image
cv2.setNumThreads(2)


def _clamp(x):
    return round(float(max(0.0, min(1.0, x))), 3)


def _find_haar():
    dirs = []
    try:
        import cv2.data as _cdata  # some OpenCV builds/packages expose this
        dirs.append(_cdata.haarcascades)
    except Exception:
        pass
    dirs.extend([
        "/usr/share/opencv4/haarcascades",
        "/usr/share/opencv/haarcascades",
        "/usr/local/share/opencv4/haarcascades",
    ])
    name = "haarcascade_frontalface_default.xml"
    for d in dirs:
        p = os.path.join(d, name)
        if os.path.isfile(p):
            c = cv2.CascadeClassifier(p)
            if not c.empty():
                return c
    return None


def _unknown(reason, conf=0.0, reasons=None):
    out = list(reasons) if reasons else []
    out.append(reason)
    return {"view": "unknown", "confidence": _clamp(conf), "reasons": out}


def analyze(path):
    img = cv2.imread(path)
    if img is None or img.size == 0:
        return _unknown("图像无法读取或损坏")
    h0, w0 = img.shape[:2]
    if h0 < 32 or w0 < 32:
        return _unknown("图像尺寸过小，无法可靠判断", 0.0)

    # Work at a bounded resolution for speed and scale-stable geometry.
    scale = min(1.0, 900.0 / float(max(h0, w0)))
    if scale < 1.0:
        img = cv2.resize(img, (int(round(w0 * scale)), int(round(h0 * scale))),
                         interpolation=cv2.INTER_AREA)
    H, W = img.shape[:2]
    reasons = []

    # 1) Mid-gray background segmentation: estimate each row's background
    # color from left/right border strips, then take the largest foreground
    # component (the clothed figure).
    sw = max(4, int(W * 0.06))
    left = np.median(img[:, :sw], axis=1)        # H x 3
    right = np.median(img[:, -sw:], axis=1)      # H x 3
    t = np.linspace(0.0, 1.0, W, dtype=np.float32)[None, :, None]
    bg = left[:, None, :] * (1.0 - t) + right[:, None, :] * t
    bgr = img.astype(np.float32)
    dist = np.linalg.norm(bgr - bg, axis=2)
    chroma = bgr.max(axis=2) - bgr.min(axis=2)
    fg = ((dist > 32.0) | (chroma > 28.0)).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    nf, lf, sf, _ = cv2.connectedComponentsWithStats(fg, 8)
    if nf > 1:
        k = 1 + int(np.argmax(sf[1:, cv2.CC_STAT_AREA]))
        fg = (lf == k).astype(np.uint8)
    fg_frac = float(fg.mean())
    if fg_frac < 0.015:
        return _unknown("灰背景分割未找到主体前景(占比%.3f)" % fg_frac, 0.1)
    reasons.append("灰背景分割前景占比 %.2f" % fg_frac)

    # 2) Skin mask in YCrCb, restricted to reasonably bright skin pixels.
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    ycrcb = cv2.cvtColor(img, cv2.COLOR_BGR2YCrCb)
    skin = ((ycrcb[:, :, 1] >= 135) & (ycrcb[:, :, 1] <= 180) &
            (ycrcb[:, :, 2] >= 80) & (ycrcb[:, :, 2] <= 135) &
            (gray > 55)).astype(np.uint8)
    skin = cv2.morphologyEx(skin, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    skin = cv2.morphologyEx(skin, cv2.MORPH_CLOSE, np.ones((11, 11), np.uint8))
    ns, ls, ss, cs = cv2.connectedComponentsWithStats(skin, 8)
    largest_skin = 0.0
    largest_w = largest_h = 0.0
    if ns > 1:
        i = 1 + int(np.argmax(ss[1:, cv2.CC_STAT_AREA]))
        largest_skin = float(ss[i, cv2.CC_STAT_AREA]) / float(W * H)
        largest_w = float(ss[i, cv2.CC_STAT_WIDTH]) / float(W)
        largest_h = float(ss[i, cv2.CC_STAT_HEIGHT]) / float(H)

    # 3) Optional Haar frontal-face detection (interpretable size/position).
    haar_area = 0.0
    haar_w = 0.0
    haar = _find_haar()
    if haar is not None:
        m = max(24, int(W * 0.045))
        det = haar.detectMultiScale(gray, scaleFactor=1.08, minNeighbors=4,
                                    minSize=(m, m))
        if len(det) > 0:
            b = max(det, key=lambda z: int(z[2]) * int(z[3]))
            haar_w = float(b[2]) / float(W)
            haar_area = float(b[2]) * float(b[3]) / float(W * H)
        reasons.append("Haar正脸框宽占比 %.2f 面积占比 %.3f" % (haar_w, haar_area))
    else:
        reasons.append("Haar模型不可用，采用肤色与轮廓几何")

    # 4) Close-up vs full-body: a close-up face produces a very large skin
    # component and/or a very large Haar face box.
    if largest_skin >= 0.045 and largest_w >= 0.25 and largest_h >= 0.25:
        conf = 0.90 + (0.05 if haar_area >= 0.03 else 0.0)
        reasons.append("最大肤色区占比 %.3f 宽 %.2f 高 %.2f，为脸部特写"
                       % (largest_skin, largest_w, largest_h))
        return {"view": "face", "confidence": _clamp(conf), "reasons": reasons}
    if haar_area >= 0.035 and haar_w >= 0.20:
        if largest_skin >= 0.025:
            reasons.append("Haar大脸框+大肤色区，为脸部特写")
            return {"view": "face", "confidence": 0.88, "reasons": reasons}
        # A lone large Haar box without skin support can be a false positive
        # on folded clothing; do not let it dominate the decision.
        reasons.append("仅有大Haar框但肤色区较小，忽略该框")
    if largest_skin >= 0.030:
        reasons.append("肤色/脸部尺度处于特写与全身之间(%.3f/%.3f)，拒绝猜测"
                       % (largest_skin, haar_area))
        return _unknown("脸部尺度不明确", 0.3, reasons)

    # Reject wide, truncated or unstructured silhouettes before guessing a back view.
    fy, fx = np.where(fg)
    if (np.ptp(fy) < H * .67 or np.ptp(fx) > W * .90 or fg_frac > .6
            or np.median(np.ptp(left,axis=1)) > 28 or np.median(np.ptp(right,axis=1)) > 28):
        return _unknown("不符合灰底单人全身构图",0.2,reasons)

    # 5) Head silhouette and face-skin location (upper body only).
    ym = max(1, int(H * 0.32))
    hys, hxs = np.where(fg[:ym] > 0)
    head_x = head_w = None
    if len(hxs) > 10:
        head_x = float(hxs.mean()) / float(W)
        head_w = max(float(hxs.max() - hxs.min()) / float(W), 0.02)

    ycut = max(1, int(H * 0.45))
    sys_, sxs = np.where(skin[:ycut] > 0)
    head_skin_frac = float(len(sxs)) / float(W * H)
    head_skin_x = float(sxs.mean()) / float(W) if len(sxs) > 0 else None

    reasons.append("头部肤色占比 %.4f，最大肤色连通域占比 %.3f"
                   % (head_skin_frac, largest_skin))

    face_skin_present = head_skin_frac >= 0.0045
    haar_present = haar_area >= 0.0025 and haar_w >= 0.065

    # 6) Back view: no face skin in the head area and no frontal Haar face.
    if not face_skin_present and not haar_present:
        if head_skin_frac <= 0.0028 and haar_area < 0.0020:
            conf = 0.90 + (0.04 if head_skin_frac < 0.0010 else 0.0)
            reasons.append("头部无成片脸部肤色且无正脸Haar响应，判为背面")
            return {"view": "back", "confidence": _clamp(conf), "reasons": reasons}
        reasons.append("头部肤色/正脸证据处于边界，拒绝猜测")
        return _unknown("正背面证据不足", 0.3, reasons)

    if head_skin_x is None or head_x is None:
        if haar_present:
            return _unknown("仅检测到人脸但头部轮廓/肤色定位失败", 0.25, reasons)
        reasons.append("头部肤色与轮廓定位不足，拒绝猜测")
        return _unknown("脸部皮肤位置不明确", 0.3, reasons)

    # 7) Facing direction from face-skin offset relative to head silhouette.
    # Negative = skin shifted toward picture-left; positive = picture-right.
    dx_norm = (head_skin_x - head_x) / head_w
    reasons.append("脸部肤色中心相对头部剪影偏移 %+.3f (左负右正)" % dx_norm)

    # Toe/boot cue from the dark lower-foot region in the foreground.
    toe_dx = 0.0
    body_center = 0.5
    ys_body, xs_body = np.where(fg[int(H * 0.25):int(H * 0.75)] > 0)
    if len(xs_body) > 10:
        body_center = float(xs_body.mean()) / float(W)
    yf0, yf1 = int(H * 0.86), int(H * 0.92)
    band = (fg[yf0:yf1] > 0) & (gray[yf0:yf1] < 55)
    fys, fxs = np.where(band)
    if len(fxs) > 20:
        foot_mid = float(fxs.min() + fxs.max()) * 0.5 / float(W)
        toe_dx = foot_mid - body_center
    reasons.append("脚尖暗色区中心相对身体中心偏移 %+.3f (左负右正)" % toe_dx)
    toe_side = -1 if toe_dx < -0.012 else (1 if toe_dx > 0.012 else 0)

    if abs(dx_norm) < 0.045:
        if toe_side != 0 and abs(toe_dx) > 0.018:
            reasons.append("脸部居中但脚尖明显偏向一侧，姿态不一致，拒绝猜测")
            return _unknown("脸部与脚尖方向不一致", 0.3, reasons)
        conf = 0.88 + (0.04 if haar_present else 0.0) + (0.02 if fg_frac < 0.30 else 0.0)
        reasons.append("脸部居中且正脸证据充分，判为正面")
        return {"view": "front", "confidence": _clamp(conf), "reasons": reasons}

    if abs(dx_norm) < 0.075:
        reasons.append("脸部偏移量处于正面/侧面边界，拒绝猜测")
        return _unknown("正侧面角度不明确", 0.3, reasons)

    view = "facing_left" if dx_norm < 0 else "facing_right"
    face_side = -1 if dx_norm < 0 else 1
    if toe_side != 0 and toe_side != face_side:
        reasons.append("脸部朝向与脚尖指向冲突，拒绝猜测")
        return _unknown("脸部与脚尖方向冲突", 0.3, reasons)
    conf = 0.86
    if abs(dx_norm) > 0.11:
        conf += 0.04
    if toe_side == face_side:
        conf += 0.04
    if haar_present:
        conf += 0.02
    reasons.append("脸部皮肤与脚尖均指向画面%s，判为%s"
                   % ("左" if view == "facing_left" else "右", view))
    return {"view": view, "confidence": _clamp(conf), "reasons": reasons}


def main():
    if len(sys.argv) != 2:
        print(json.dumps(_unknown("用法: python3 visual_qa.py 图片路径"), ensure_ascii=False))
        return
    try:
        with Image.open(sys.argv[1]) as im:
            if im.width * im.height > 40000000 or min(im.size)<32:
                raise ValueError("图片尺寸异常")
            im.load()
            size = list(im.size)
        result = analyze(sys.argv[1])
        result["pixels"] = size
    except Exception as e:
        result = _unknown("分析异常: %s" % str(e), 0.0)
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
