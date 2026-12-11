import * as THREE from "three";
// Return the original map for neutral colors; otherwise keep its alpha and sampler settings.
function tintTexture(source, chosen, baseline, accent, accentBaseline) {
  if (!source || !chosen || typeof document === "undefined") return source;
  const neutralColor = chosen.toLowerCase() === baseline.toLowerCase();
  const neutralAccent = !accent || accent.toLowerCase() === (accentBaseline ?? baseline).toLowerCase();
  if (neutralColor && neutralAccent) return source;
  const image = source.image;
  if (!image?.width || !image?.height) return source;
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const pixels = data.data;
  const srgb = (c) => {
    const col = new THREE.Color(c).convertLinearToSRGB();
    return [col.r, col.g, col.b];
  };
  const target = srgb(chosen);
  const original = srgb(baseline);
  const highlight = accent ? srgb(accent) : target;
  const highlightBase = accent ? srgb(accentBaseline ?? baseline) : original;
  for (let i = 0; i < pixels.length; i += 4) {
    const lum = (pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722) / 255;
    const mix = accent ? THREE.MathUtils.smoothstep(lum, 0.12, 0.55) * 0.65 : 0;
    for (let c = 0; c < 3; c++) {
      const ratio = THREE.MathUtils.lerp(target[c] / Math.max(0.08, original[c]), highlight[c] / Math.max(0.08, highlightBase[c]), mix);
      pixels[i + c] = Math.round(Math.min(255, pixels[i + c] * Math.min(4, ratio)));
    }
  }
  ctx.putImageData(data, 0, 0);
  const result = source.clone();
  result.source = new THREE.Source(canvas);
  result.needsUpdate = true;
  return result;
}
function fabricTexture(pattern) {
  if (!pattern || pattern === "solid" || typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "#c6c6c6";
  for (let x = 0; x < 128; x += 32) ctx.fillRect(x, 0, 5, 128);
  if (pattern === "check") for (let y = 0; y < 128; y += 32) ctx.fillRect(0, y, 128, 5);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(4, 4);
  return texture;
}
export {
  fabricTexture,
  tintTexture
};
