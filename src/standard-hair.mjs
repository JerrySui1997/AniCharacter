function hairDefinition(asset) {
  const standard = asset?.extras?.aniStandard;
  const hair = standard?.hair;
  if (standard?.version !== 1 || !Array.isArray(hair?.styles) || hair.styles.length < 2 ||
      !hair.styles.every(name => typeof name === 'string' && name.length > 0) ||
      new Set(hair.styles).size !== hair.styles.length || !hair.styles.includes(hair.selected) ||
      !Number.isInteger(hair.hiddenMaterial) || hair.hiddenMaterial < 0) return null;
  return hair;
}

function styleInfo(primitive, hair) {
  const info = primitive.extras?.aniHair;
  return info && hair.styles.includes(info.style) && Number.isInteger(info.material) &&
    info.material >= 0 && info.material !== hair.hiddenMaterial ? info : null;
}

/** Load the artist's real materials for every selectable style. The saved GLB masks inactive styles. */
export function configureHairForEditor(json) {
  const hair = hairDefinition(json.asset);
  if (!hair || !json.materials?.[hair.hiddenMaterial]) return;
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      const info = styleInfo(primitive, hair);
      if (info && json.materials[info.material]) primitive.material = info.material;
    }
  }
}

/** Visibility belongs to this character instance even when several cast members share source geometry. */
export function createStandardHair(model, sourceAsset, initialStyle) {
  const hair = hairDefinition(sourceAsset);
  if (!hair) return null;
  const surfaces = [];
  model.traverse(object => {
    const style = object.geometry?.userData?.aniHair?.style;
    if (object.isMesh && hair.styles.includes(style)) surfaces.push([object, style]);
  });
  const available = new Set(surfaces.map(([,style]) => style));
  if (!hair.styles.every(style => available.has(style) || style === hair.bare)) return null;
  const state = {
    styles: [...hair.styles],
    bare: hair.bare,
    thumbnails: Object.fromEntries(hair.styles.flatMap(style => {
      const thumbnail = hair.thumbnails?.[style];
      return typeof thumbnail === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(thumbnail)
        ? [[style, thumbnail]] : [];
    })),
    selected: hair.selected,
    hiddenMaterial: hair.hiddenMaterial,
    set(value) {
      this.selected = this.styles.includes(value) ? value : hair.selected;
      for (const [object, style] of surfaces) object.visible = style === this.selected;
    },
  };
  state.set(initialStyle);
  return state;
}

/** Make the selected hairstyle visible in ordinary glTF viewers, including viewers without variants. */
export function writeHairMaterial(primitive, state) {
  if (!state) return;
  const info = styleInfo(primitive, state);
  if (info) primitive.material = info.style === state.selected ? info.material : state.hiddenMaterial;
}

export function writeHairDefault(json, state) {
  const hair = hairDefinition(json.asset);
  if (hair && state && hair.styles.includes(state.selected)) hair.selected = state.selected;
}
