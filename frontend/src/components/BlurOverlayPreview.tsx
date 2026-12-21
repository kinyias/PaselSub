import React, { useEffect, useRef } from 'react';
import type { OverlayItem } from '../types';

interface BlurOverlayPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  overlay: OverlayItem;
  isPlaying: boolean;
  currentTime: number;
  aspectRatio: string;
}

let noisePatternCanvas: HTMLCanvasElement | null = null;
function getNoisePatternCanvas(): HTMLCanvasElement {
  if (noisePatternCanvas) return noisePatternCanvas;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(64, 64);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 110 + Math.floor(Math.random() * 145);
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  noisePatternCanvas = c;
  return c;
}

function applyFeatherMask(ctx: CanvasRenderingContext2D, w: number, h: number, softness: number) {
  const s = Math.min(1, Math.max(0, softness));
  if (s <= 0) return;
  const maxF = Math.floor((Math.min(w, h) - 2) / 2);
  const feather = Math.min(maxF, Math.round(s * Math.min(w, h) * 0.12));
  if (feather < 1) return;
  const mask = document.createElement('canvas');
  mask.width = w;
  mask.height = h;
  const mctx = mask.getContext('2d');
  if (!mctx) return;
  mctx.filter = `blur(${feather}px)`;
  mctx.fillStyle = '#fff';
  mctx.fillRect(feather, feather, Math.max(1, w - 2 * feather), Math.max(1, h - 2 * feather));
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.restore();
}

/** Draw delogo-style bilinear border interpolation (matches reference `m0` & FFmpeg delogo). */
function drawDelogo(
  dst: CanvasRenderingContext2D,
  srcCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
) {
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!sctx) return false;
  const u = Math.max(0, sx - 1);
  const p = Math.max(0, sy - 1);
  const f = Math.min(srcCanvas.width, sx + sw + 1);
  const m = Math.min(srcCanvas.height, sy + sh + 1);
  const g = f - u;
  const v = m - p;
  if (g < 3 || v < 3) return false;

  let imgData: ImageData;
  try {
    imgData = sctx.getImageData(u, p, g, v);
  } catch {
    return false;
  }
  const h = imgData.data;
  const sample = (x: number, y: number, ch: number) => {
    const cx = Math.max(0, Math.min(g - 1, x - u));
    const cy = Math.max(0, Math.min(v - 1, y - p));
    return h[(cy * g + cx) * 4 + ch];
  };

  const top = new Float32Array(sw * 3);
  const bot = new Float32Array(sw * 3);
  for (let x = 0; x < sw; x++) {
    const ax = sx + x;
    for (let ch = 0; ch < 3; ch++) {
      top[x * 3 + ch] = sample(ax, sy - 1, ch);
      bot[x * 3 + ch] = sample(ax, sy + sh, ch);
    }
  }

  const out = new ImageData(sw, sh);
  const td = out.data;
  for (let y = 0; y < sh; y++) {
    const ay = sy + y;
    const B = sh - y;
    const F = y + 1;
    const H = Math.min(F, B);
    const Y = H * H;
    const l0 = sample(sx - 1, ay, 0);
    const l1 = sample(sx - 1, ay, 1);
    const l2 = sample(sx - 1, ay, 2);
    const r0 = sample(sx + sw, ay, 0);
    const r1 = sample(sx + sw, ay, 1);
    const r2 = sample(sx + sw, ay, 2);
    for (let x = 0; x < sw; x++) {
      const X = sw - x;
      const O = x + 1;
      const K = Math.min(O, X);
      const ne = K * K;
      const de = ne + Y || 1;
      const idx = (y * sw + x) * 4;
      const ti = x * 3;
      td[idx] = (((l0 * X + r0 * O) / (sw + 1)) * Y + ((top[ti] * B + bot[ti] * F) / (sh + 1)) * ne) / de;
      td[idx + 1] =
        (((l1 * X + r1 * O) / (sw + 1)) * Y + ((top[ti + 1] * B + bot[ti + 1] * F) / (sh + 1)) * ne) / de;
      td[idx + 2] =
        (((l2 * X + r2 * O) / (sw + 1)) * Y + ((top[ti + 2] * B + bot[ti + 2] * F) / (sh + 1)) * ne) / de;
      td[idx + 3] = 255;
    }
  }

  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  tmp.getContext('2d')?.putImageData(out, 0, 0);
  dst.imageSmoothingEnabled = true;
  dst.imageSmoothingQuality = 'high';
  dst.drawImage(tmp, 0, 0, sw, sh, 0, 0, dw, dh);
  return true;
}

/** Draw Gaussian-blurred crop using offscreen downsample + blur(3px) (matches reference `wy`/`Ey`). */
function drawGaussianCrop(
  dst: CanvasRenderingContext2D,
  srcCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  opacityPct: number,
) {
  const rad = Math.max(4, Math.min(180, (Math.min(srcCanvas.width, srcCanvas.height) / 28) * Math.min(5, Math.max(1, opacityPct / 100))));
  const scale = Math.min(1, Math.max(0.02, 3 / Math.max(rad, 3)));
  const smallW = Math.max(1, Math.round(sw * scale));
  const smallH = Math.max(1, Math.round(sh * scale));
  const m = 9;

  const wc = document.createElement('canvas');
  wc.width = smallW + m * 2;
  wc.height = smallH + m * 2;
  const wctx = wc.getContext('2d');
  if (!wctx) return;

  wctx.imageSmoothingEnabled = true;
  wctx.imageSmoothingQuality = 'high';
  wctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, wc.width, wc.height);
  wctx.drawImage(srcCanvas, sx, sy, sw, sh, m, m, smallW, smallH);
  wctx.save();
  wctx.filter = 'blur(3px)';
  wctx.drawImage(wc, 0, 0);
  wctx.restore();

  dst.imageSmoothingEnabled = true;
  dst.imageSmoothingQuality = 'high';
  dst.drawImage(wc, m, m, smallW, smallH, 0, 0, dw, dh);
}

/** Draw current video frame onto a matching-aspect buffer canvas (respecting contain/cover). */
function captureVideoFrame(video: HTMLVideoElement, frameW: number, frameH: number, isCover: boolean): HTMLCanvasElement | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || frameW <= 0 || frameH <= 0) return null;

  const buf = document.createElement('canvas');
  buf.width = frameW;
  buf.height = frameH;
  const bctx = buf.getContext('2d', { willReadFrequently: true });
  if (!bctx) return null;

  const vRatio = vw / vh;
  const fRatio = frameW / frameH;
  let dw = frameW;
  let dh = frameH;
  let dx = 0;
  let dy = 0;
  if (isCover ? vRatio > fRatio : vRatio < fRatio) {
    dw = frameH * vRatio;
    dx = (frameW - dw) / 2;
  } else {
    dh = frameW / vRatio;
    dy = (frameH - dh) / 2;
  }
  try {
    bctx.drawImage(video, dx, dy, dw, dh);
  } catch {
    return null;
  }
  return buf;
}

export const BlurOverlayPreview: React.FC<BlurOverlayPreviewProps> = ({
  videoRef,
  overlay,
  isPlaying,
  currentTime,
  aspectRatio,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let rafId = 0;

    const render = () => {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video || video.readyState < 2) return;

      const parent = canvas.parentElement;
      const frame = parent?.parentElement;
      if (!parent || !frame) return;

      const fw = Math.max(2, Math.round(frame.clientWidth));
      const fh = Math.max(2, Math.round(frame.clientHeight));
      const dw = Math.max(2, Math.round(parent.clientWidth));
      const dh = Math.max(2, Math.round(parent.clientHeight));
      if (canvas.width !== dw || canvas.height !== dh) {
        canvas.width = dw;
        canvas.height = dh;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, dw, dh);

      const isCover = aspectRatio !== 'original';
      const frameBuf = captureVideoFrame(video, fw, fh, isCover);
      if (!frameBuf) return;

      const sx = Math.max(0, Math.min(fw - 2, Math.round((overlay.x / 100) * fw)));
      const sy = Math.max(0, Math.min(fh - 2, Math.round((overlay.y / 100) * fh)));
      const sw = Math.max(2, Math.min(fw - sx, Math.round((overlay.width / 100) * fw)));
      const sh = Math.max(2, Math.min(fh - sy, Math.round((overlay.height / 100) * fh)));

      const style = overlay.blurStyle || 'gaussian';
      const opacityPct = overlay.blurOpacity ?? 100;
      const alpha = Math.min(1, Math.max(0, opacityPct / 100));
      const softness = overlay.softness ?? 0.5;

      if (style === 'pixelate') {
        const scaledPs = Math.round((overlay.pixelSize || 16) * (fw / 1280));
        const ps = Math.max(2, Math.min(Math.floor(Math.min(sw, sh) / 2) || 2, scaledPs));
        const cw = Math.max(1, Math.round(sw / ps));
        const ch = Math.max(1, Math.round(sh / ps));
        const small = document.createElement('canvas');
        small.width = cw;
        small.height = ch;
        const sctx = small.getContext('2d');
        if (sctx) {
          sctx.imageSmoothingEnabled = true;
          sctx.imageSmoothingQuality = 'high';
          sctx.drawImage(frameBuf, sx, sy, sw, sh, 0, 0, cw, ch);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(small, 0, 0, cw, ch, 0, 0, dw, dh);
          ctx.imageSmoothingEnabled = true;
        }
        applyFeatherMask(ctx, dw, dh, softness);
      } else if (style === 'blurStrip') {
        drawGaussianCrop(ctx, frameBuf, sx, sy, sw, sh, dw, dh, opacityPct);
        const dark = Math.min(1, Math.max(0, (overlay.stripDarkness ?? 35) / 100)) * Math.min(1, Math.max(0.2, alpha));
        if (dark > 0) {
          ctx.save();
          ctx.globalAlpha = dark;
          ctx.fillStyle = '#000';
          ctx.fillRect(0, 0, dw, dh);
          ctx.restore();
        }
        applyFeatherMask(ctx, dw, dh, softness);
      } else if (style === 'frostedGlass') {
        drawGaussianCrop(ctx, frameBuf, sx, sy, sw, sh, dw, dh, opacityPct);
        const grain = Math.min(1, Math.max(0, (overlay.frostGrain ?? 30) / 100)) * 0.55 * Math.min(1, Math.max(0.2, alpha));
        if (grain > 0) {
          const pat = ctx.createPattern(getNoisePatternCanvas(), 'repeat');
          if (pat) {
            ctx.save();
            ctx.globalAlpha = grain;
            ctx.fillStyle = pat;
            ctx.fillRect(0, 0, dw, dh);
            ctx.restore();
          }
        }
        applyFeatherMask(ctx, dw, dh, softness);
      } else if (style === 'removeLogo' || style === 'removeSubtitle') {
        drawDelogo(ctx, frameBuf, sx, sy, sw, sh, dw, dh);
        applyFeatherMask(ctx, dw, dh, softness);
      } else {
        // gaussian
        drawGaussianCrop(ctx, frameBuf, sx, sy, sw, sh, dw, dh, opacityPct);
        if (alpha < 1) {
          ctx.save();
          ctx.globalCompositeOperation = 'destination-in';
          ctx.fillStyle = `rgba(255,255,255,${alpha})`;
          ctx.fillRect(0, 0, dw, dh);
          ctx.restore();
        }
        applyFeatherMask(ctx, dw, dh, softness);
      }
    };

    render();
    let ro: ResizeObserver | null = null;
    const canvasEl = canvasRef.current;
    const parentEl = canvasEl?.parentElement;
    const frameEl = parentEl?.parentElement;
    if (typeof ResizeObserver !== 'undefined' && (frameEl || parentEl)) {
      ro = new ResizeObserver(() => render());
      if (frameEl) ro.observe(frameEl);
      if (parentEl) ro.observe(parentEl);
    }
    if (isPlaying) {
      const tick = () => {
        render();
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    videoRef,
    isPlaying,
    currentTime,
    aspectRatio,
    overlay.x,
    overlay.y,
    overlay.width,
    overlay.height,
    overlay.blurStyle,
    overlay.blurOpacity,
    overlay.softness,
    overlay.pixelSize,
    overlay.stripDarkness,
    overlay.frostGrain,
    overlay.delogoBand,
  ]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        display: 'block',
      }}
    />
  );
};
