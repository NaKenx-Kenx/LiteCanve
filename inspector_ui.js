import {
  state, BLEND_MODES, SYSTEM_FONTS, GOOGLE_FONTS, CANVAS_PRESETS,
  rgbaToCss, clamp, clamp01, getSelectedNode, emitInvalidate, markDirty, notify
} from './state.js';
import {
  snapshotNode, commitNodeSnapshot, setLayerAlpha, setLayerBlendMode,
  updateTransform, updateCanvasConfig, setLayerName
} from './hierarchy.js';
import {
  getGradientDef, gradientPreviewCss, openColorPopover, openGradientPopover
} from './shared_color_gradients.js';

const h = (tag, attrs = {}, children = []) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = !!v;
    else if (k === 'value') el.value = String(v);
    else el.setAttribute(k, String(v));
  }
  for (const c of (Array.isArray(children) ? children : [children])) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
};

function colorSwatchBtn(title, color, onLive, onDone) {
  const fill = h('span', { style: `background:${rgbaToCss(color)}` });
  const btn = h('button', {
    class: 'color-btn',
    type: 'button',
    'data-pop-trigger': '1',
    title,
    onclick: () => {
      openColorPopover(btn, title, color, (c) => {
        fill.style.background = rgbaToCss(c);
        onLive(c);
      }, (c) => {
        fill.style.background = rgbaToCss(c);
        onDone(c);
      });
    }
  }, [fill]);
  return btn;
}

function gradSwatchBtn(title, inlineDef, gradRefId, onChange) {
  const preview = () => gradientPreviewCss(getGradientDef(gradRefId, inlineDef));
  const fill = h('span', { style: `background:${preview()}` });
  const btn = h('button', {
    class: 'color-btn',
    type: 'button',
    'data-pop-trigger': '1',
    title,
    onclick: () => {
      openGradientPopover(btn, title, inlineDef, gradRefId, (def, refId, commit) => {
        gradRefId = refId;
        fill.style.background = gradientPreviewCss(getGradientDef(refId, def));
        onChange(def, refId, commit);
      });
    }
  }, [fill]);
  return btn;
}

function sliderRow(label, min, max, step, value, fmt, onLive, onCommit, onStart) {
  const valEl = h('span', { class: 'tb-sep', text: fmt(value) });
  let startVal = value;
  const input = h('input', {
    type: 'range', min, max, step, value,
    onpointerdown: () => { startVal = parseFloat(input.value); onStart?.(startVal); },
    oninput: () => {
      const v = parseFloat(input.value);
      valEl.textContent = fmt(v);
      onLive(v);
    },
    onchange: () => onCommit?.(parseFloat(input.value), startVal)
  });
  return h('div', { class: 'ctrl-row' }, [h('span', {}, [label, ' ', valEl]), input]);
}

function fxSlider(node, label, min, max, step, value, fmt, apply) {
  let prev = null;
  return sliderRow(label, min, max, step, value, fmt,
    (v) => { apply(v); emitInvalidate({ layerId: node.id }); markDirty({ topic: 'render' }); },
    () => { if (prev) commitNodeSnapshot(node.id, prev); prev = null; },
    () => { prev = snapshotNode(node); }
  );
}

function numMini(label, value, step, onChange) {
  const input = h('input', {
    type: 'number', step, value: Math.round(value * 100) / 100,
    onchange: () => onChange(parseFloat(input.value) || 0)
  });
  return h('label', { class: 'ctrl-mini' }, [h('span', { text: label }), input]);
}

function mutateNode(node, fn, invalidate = true, commitPrev = null) {
  const prev = commitPrev || snapshotNode(node);
  fn(node);
  if (commitPrev !== false) commitNodeSnapshot(node.id, prev);
  if (invalidate) emitInvalidate({ layerId: node.id });
  markDirty({ skipCacheRebuild: !invalidate, topic: 'render' });
}

export function renderInspector({ onAutoRemoveBg, onToggleEraser }) {
  const body = document.getElementById('inspector-body');
  const title = document.getElementById('insp-title');
  const node = getSelectedNode();
  body.innerHTML = '';

  if (!node) {
    title.textContent = 'Canvas';
    const c = state.canvas;
    const presetSel = h('select', {
      onchange: () => {
        const pr = CANVAS_PRESETS.find((p) => p.id === presetSel.value);
        if (pr && pr.id !== 'custom') updateCanvasConfig({ preset: pr.id, w: pr.w, h: pr.h });
        else updateCanvasConfig({ preset: 'custom' }, false);
      }
    }, CANVAS_PRESETS.map((p) => h('option', { value: p.id, text: p.label, selected: p.id === c.preset })));

    const bgGroup = h('div', { class: 'insp-group' }, [
      h('div', { class: 'ig-title', text: 'Dimensions & Background' }),
      h('label', { class: 'ctrl-row' }, [h('span', { text: 'Preset' }), presetSel]),
      h('div', { class: 'ctrl-grid2' }, [
        numMini('Width (px)', c.w, 1, (v) => updateCanvasConfig({ w: Math.round(v), preset: 'custom' })),
        numMini('Height (px)', c.h, 1, (v) => updateCanvasConfig({ h: Math.round(v), preset: 'custom' }))
      ]),
      h('div', { class: 'seg' }, ['transparent', 'solid', 'grad'].map((m) =>
        h('button', {
          class: 'btn-mini' + (c.bgMode === m ? ' active' : ''),
          text: m === 'transparent' ? 'Transp.' : m === 'solid' ? 'Solid' : 'Gradient',
          onclick: () => { updateCanvasConfig({ bgMode: m }); notify('inspector'); }
        })
      ))
    ]);

    if (c.bgMode === 'solid') {
      bgGroup.appendChild(h('div', { class: 'ctrl-row' }, [
        h('span', { text: 'BG Color' }),
        colorSwatchBtn('Canvas BG Color', c.bgColor,
          (col) => { c.bgColor = col; markDirty({ topic: 'render' }); },
          (col) => updateCanvasConfig({ bgColor: col })
        )
      ]));
    } else if (c.bgMode === 'grad') {
      bgGroup.appendChild(h('div', { class: 'ctrl-row' }, [
        h('span', { text: 'BG Gradient' }),
        gradSwatchBtn('Canvas BG Gradient', c.bgGradInline, c.bgGradRefId,
          (def, refId, commit) => {
            if (refId) c.bgGradRefId = refId;
            else { c.bgGradRefId = undefined; c.bgGradInline = def; }
            if (commit) updateCanvasConfig({ bgGradRefId: c.bgGradRefId, bgGradInline: c.bgGradInline });
            else markDirty({ topic: 'render' });
          })
      ]));
    }

    body.appendChild(bgGroup);
    body.appendChild(h('div', { class: 'insp-group' }, [
      h('div', { class: 'ig-title', text: 'Quick Guide' }),
      h('p', { class: 'tb-sep', text: 'Import PNG, JPG, WEBP, SVG, or PSD from your device, or add Text, Shape, Line, or Polygon layers. Double-click text on canvas to edit inline. Use Space + drag to pan and wheel to zoom.' })
    ]));
    return;
  }

  title.textContent = `${node.kind[0].toUpperCase()}${node.kind.slice(1)} Inspector`;

  const layerGroup = h('div', { class: 'insp-group' }, [
    h('div', { class: 'ig-title', text: 'Layer & Transform' }),
    h('label', { class: 'ctrl-row' }, [
      h('span', { text: 'Name' }),
      h('input', { type: 'text', value: node.name, onchange: (e) => setLayerName(node.id, e.target.value) })
    ]),
    sliderRow('Opacity', 0, 1, 0.01, node.alpha, (v) => `${Math.round(v * 100)}%`,
      (v) => setLayerAlpha(node.id, v, false),
      (v, prevA) => setLayerAlpha(node.id, v, true, prevA)
    ),
    h('label', { class: 'ctrl-row' }, [
      h('span', { text: 'Blend' }),
      h('select', { onchange: (e) => setLayerBlendMode(node.id, e.target.value) },
        BLEND_MODES.map((m) => h('option', { value: m, text: m, selected: m === node.blendMode }))
      )
    ]),
    h('div', { class: 'ctrl-grid2' }, [
      numMini('X', node.transform.x, 1, (v) => { const p = snapshotNode(node); updateTransform(node.id, { x: v }); commitNodeSnapshot(node.id, p); }),
      numMini('Y', node.transform.y, 1, (v) => { const p = snapshotNode(node); updateTransform(node.id, { y: v }); commitNodeSnapshot(node.id, p); }),
      numMini('W', node.transform.w, 1, (v) => { const p = snapshotNode(node); updateTransform(node.id, { w: v }, true); commitNodeSnapshot(node.id, p); }),
      numMini('H', node.transform.h, 1, (v) => { const p = snapshotNode(node); updateTransform(node.id, { h: v }, true); commitNodeSnapshot(node.id, p); }),
      numMini('Rotate°', node.transform.rotDeg, 1, (v) => { const p = snapshotNode(node); updateTransform(node.id, { rotDeg: v }); commitNodeSnapshot(node.id, p); }),
      numMini('Scale X', node.transform.scaleX, 0.05, (v) => { const p = snapshotNode(node); updateTransform(node.id, { scaleX: clamp(v, 0.1, 8) }); commitNodeSnapshot(node.id, p); })
    ])
  ]);
  body.appendChild(layerGroup);

  const p = node.payload;
  if (node.kind === 'text') {
    const fonts = [...new Set([...SYSTEM_FONTS, ...GOOGLE_FONTS, p.fontFamily])];
    let textPrev = null;
    const ta = h('textarea', {
      rows: 2,
      style: 'width:100%;background:var(--bg-0);border:1px solid var(--line);border-radius:4px;padding:5px;resize:vertical;',
      value: p.text,
      onfocus: () => { textPrev = snapshotNode(node); },
      oninput: () => { p.text = ta.value; emitInvalidate({ layerId: node.id }); markDirty({ topic: 'render' }); },
      onchange: () => { if (textPrev) commitNodeSnapshot(node.id, textPrev); textPrev = null; }
    });
    const textGroup = h('div', { class: 'insp-group' }, [
      h('div', { class: 'ig-title', text: 'Text' }),
      ta,
      h('label', { class: 'ctrl-row' }, [
        h('span', { text: 'Font' }),
        h('select', {
          onchange: (e) => {
            mutateNode(node, () => { p.fontFamily = e.target.value; });
          }
        }, fonts.map((f) => h('option', { value: f, text: f, selected: f === p.fontFamily })))
      ]),
      fxSlider(node, 'Size', 8, 240, 1, p.size, (v) => `${Math.round(v)}px`, (v) => { p.size = v; }),
      h('div', { class: 'seg' }, [
        h('button', { class: 'btn-mini' + (p.bold ? ' active' : ''), text: 'B', onclick: () => { mutateNode(node, () => { p.bold = !p.bold; }); notify('inspector'); } }),
        h('button', { class: 'btn-mini' + (p.italic ? ' active' : ''), text: 'I', onclick: () => { mutateNode(node, () => { p.italic = !p.italic; }); notify('inspector'); } }),
        h('button', { class: 'btn-mini' + (p.underline ? ' active' : ''), text: 'U', onclick: () => { mutateNode(node, () => { p.underline = !p.underline; }); notify('inspector'); } }),
        h('button', { class: 'btn-mini' + (p.strikethrough ? ' active' : ''), text: 'S', onclick: () => { mutateNode(node, () => { p.strikethrough = !p.strikethrough; }); notify('inspector'); } })
      ]),
      h('div', { class: 'seg' }, ['left', 'center', 'right'].map((al) =>
        h('button', {
          class: 'btn-mini' + (p.align === al ? ' active' : ''),
          text: al[0].toUpperCase() + al.slice(1),
          onclick: () => { mutateNode(node, () => { p.align = al; }); notify('inspector'); }
        })
      )),
      fxSlider(node, 'Spacing', -8, 40, 0.5, p.letterSpacing || 0, (v) => `${v}px`, (v) => { p.letterSpacing = v; }),
      fxSlider(node, 'Line H.', 0.8, 3, 0.05, p.lineHeight || 1.2, (v) => v.toFixed(2), (v) => { p.lineHeight = v; }),
      buildFillSection(node, ['solid', 'grad'], 'Text Fill')
    ]);
    body.appendChild(textGroup);
  } else if (node.kind === 'shape') {
    body.appendChild(h('div', { class: 'insp-group' }, [
      h('div', { class: 'ig-title', text: 'Shape' }),
      h('label', { class: 'ctrl-row' }, [
        h('span', { text: 'Type' }),
        h('select', { onchange: (e) => { mutateNode(node, () => { p.shapeType = e.target.value; }); notify('inspector'); } },
          ['rounded', 'rect', 'circle', 'ellipse', 'triangle', 'diamond'].map((t) =>
            h('option', { value: t, text: t, selected: p.shapeType === t })
          ))
      ]),
      p.shapeType === 'rounded' ? fxSlider(node, 'Radius', 0, 200, 1, p.cornerRadius ?? 24, (v) => `${Math.round(v)}px`, (v) => { p.cornerRadius = v; }) : null,
      buildFillSection(node, ['none', 'solid', 'grad'], 'Fill')
    ]));
  } else if (node.kind === 'polygon') {
    body.appendChild(h('div', { class: 'insp-group' }, [
      h('div', { class: 'ig-title', text: 'Polygon / Star' }),
      fxSlider(node, 'Sides', 3, 24, 1, p.sides ?? 6, (v) => `${Math.round(v)}`, (v) => { p.sides = Math.round(v); }),
      fxSlider(node, 'Inner Ratio', 0.15, 1, 0.02, p.innerRatio ?? 1, (v) => v.toFixed(2), (v) => { p.innerRatio = v; }),
      fxSlider(node, 'Corner', 0, 60, 1, p.cornerRadius ?? 0, (v) => `${Math.round(v)}px`, (v) => { p.cornerRadius = v; }),
      buildFillSection(node, ['none', 'solid', 'grad'], 'Fill')
    ]));
  } else if (node.kind === 'line') {
    body.appendChild(h('div', { class: 'insp-group' }, [
      h('div', { class: 'ig-title', text: 'Line' }),
      h('label', { class: 'ctrl-row' }, [
        h('span', { text: 'Style' }),
        h('select', { onchange: (e) => mutateNode(node, () => { p.lineStyle = e.target.value; }) },
          ['solid', 'dashed', 'dotted'].map((s) => h('option', { value: s, text: s, selected: p.lineStyle === s }))
        )
      ]),
      h('div', { class: 'ctrl-grid2' }, [
        h('label', { class: 'ctrl-mini' }, [h('span', { text: 'Start Cap' }),
          h('select', { onchange: (e) => mutateNode(node, () => { p.startCap = e.target.value; }) },
            ['none', 'arrow', 'dot', 'bar'].map((s) => h('option', { value: s, text: s, selected: p.startCap === s }))
          )]),
        h('label', { class: 'ctrl-mini' }, [h('span', { text: 'End Cap' }),
          h('select', { onchange: (e) => mutateNode(node, () => { p.endCap = e.target.value; }) },
            ['none', 'arrow', 'dot', 'bar'].map((s) => h('option', { value: s, text: s, selected: p.endCap === s }))
          )])
      ]),
      fxSlider(node, 'Thickness', 1, 40, 1, p.strokeWidth ?? 8, (v) => `${Math.round(v)}px`, (v) => { p.strokeWidth = v; }),
      buildFillSection(node, ['solid', 'grad'], 'Stroke Paint')
    ]));
  } else if (node.kind === 'image') {
    body.appendChild(h('div', { class: 'insp-group' }, [
      h('div', { class: 'ig-title', text: 'Image' }),
      h('div', { class: 'ctrl-row' }, [
        h('span', { text: 'Source' }),
        h('span', { class: 'tb-sep', text: `${p.naturalW || 0}×${p.naturalH || 0}px` })
      ]),
      h('div', { class: 'seg' }, [
        h('button', { class: 'btn-mini' + (p.flipX ? ' active' : ''), text: 'Flip H', onclick: () => { mutateNode(node, () => { p.flipX = !p.flipX; }); notify('inspector'); } }),
        h('button', { class: 'btn-mini' + (p.flipY ? ' active' : ''), text: 'Flip V', onclick: () => { mutateNode(node, () => { p.flipY = !p.flipY; }); notify('inspector'); } })
      ]),
      sliderRow('BG Tolerance', 5, 70, 1, state.ui.bgTolerance, (v) => `${Math.round(v)}`,
        (v) => { state.ui.bgTolerance = v; }
      ),
      h('div', { class: 'seg' }, [
        h('button', { class: 'btn-mini', text: 'Auto Remove BG', onclick: () => onAutoRemoveBg?.() }),
        h('button', {
          class: 'btn-mini' + (state.ui.tool === 'eraser' ? ' active' : ''),
          text: state.ui.tool === 'eraser' ? 'Eraser ON' : 'Manual Eraser',
          onclick: () => onToggleEraser?.()
        })
      ]),
      state.ui.tool === 'eraser' ? sliderRow('Brush Size', 6, 120, 1, state.ui.eraserSize, (v) => `${Math.round(v)}px`,
        (v) => { state.ui.eraserSize = v; }
      ) : null
    ]));
  }

  body.appendChild(buildEffectsSections(node));
}

function buildFillSection(node, modes, label) {
  const p = node.payload;
  const wrap = h('div', { style: 'display:flex;flex-direction:column;gap:6px;' }, [
    h('div', { class: 'seg' }, modes.map((m) =>
      h('button', {
        class: 'btn-mini' + (p.fillMode === m || (m === 'grad' && p.fillMode === 'shared_grad') ? ' active' : ''),
        text: m === 'none' ? 'None' : m === 'solid' ? 'Solid' : 'Gradient',
        onclick: () => { mutateNode(node, () => { p.fillMode = m; }); notify('inspector'); }
      })
    ))
  ]);
  if (p.fillMode === 'solid') {
    wrap.appendChild(h('div', { class: 'ctrl-row' }, [
      h('span', { text: label }),
      colorSwatchBtn(label, p.fillColor,
        (c) => { p.fillColor = c; emitInvalidate({ layerId: node.id }); markDirty({ topic: 'render' }); },
        (c) => mutateNode(node, () => { p.fillColor = c; })
      )
    ]));
  } else if (p.fillMode === 'grad' || p.fillMode === 'shared_grad') {
    wrap.appendChild(h('div', { class: 'ctrl-row' }, [
      h('span', { text: label }),
      gradSwatchBtn(label, p.fillGradInline, p.fillGradRefId,
        (def, refId, commit) => {
          if (refId) { p.fillGradRefId = refId; p.fillMode = 'shared_grad'; }
          else { p.fillGradRefId = undefined; p.fillGradInline = def; p.fillMode = 'grad'; }
          if (commit) mutateNode(node, () => {});
          else { emitInvalidate({ layerId: node.id }); markDirty({ topic: 'render' }); }
        }
      )
    ]));
  }
  return wrap;
}

function buildEffectsSections(node) {
  const fx = node.fx;
  const wrap = h('div', { style: 'display:flex;flex-direction:column;gap:10px;' });
  const inv = () => { emitInvalidate({ layerId: node.id }); markDirty({ topic: 'render' }); };

  const out = fx.outline;
  const outGrp = h('div', { class: 'insp-group' }, [
    h('div', { class: 'ig-title' }, [
      h('span', { text: 'Outline' }),
      h('label', { class: 'ctrl-check' }, [
        h('input', {
          type: 'checkbox', checked: out.enabled,
          onchange: (e) => { mutateNode(node, () => { out.enabled = e.target.checked; }); notify('inspector'); }
        }),
        h('span', { text: 'On' })
      ])
    ])
  ]);
  if (out.enabled) {
    outGrp.append(
      fxSlider(node, 'Width', 0.5, 40, 0.5, out.width, (v) => `${v}px`, (v) => { out.width = v; }),
      h('label', { class: 'ctrl-row' }, [
        h('span', { text: 'Join' }),
        h('select', { onchange: (e) => mutateNode(node, () => { out.join = e.target.value; }) },
          ['round', 'miter', 'bevel'].map((j) => h('option', { value: j, text: j, selected: out.join === j }))
        )
      ]),
      h('div', { class: 'seg' }, ['solid', 'grad'].map((m) =>
        h('button', {
          class: 'btn-mini' + ((m === 'grad' ? out.mode !== 'solid' : out.mode === 'solid') ? ' active' : ''),
          text: m === 'solid' ? 'Solid' : 'Gradient',
          onclick: () => { mutateNode(node, () => { out.mode = m; }); notify('inspector'); }
        })
      )),
      out.mode === 'solid'
        ? h('div', { class: 'ctrl-row' }, [
            h('span', { text: 'Color' }),
            colorSwatchBtn('Outline Color', out.color,
              (c) => { out.color = c; inv(); },
              (c) => mutateNode(node, () => { out.color = c; })
            )
          ])
        : h('div', { class: 'ctrl-row' }, [
            h('span', { text: 'Gradient' }),
            gradSwatchBtn('Outline Gradient', out.gradInline, out.gradRefId,
              (def, refId, commit) => {
                if (refId) { out.gradRefId = refId; out.mode = 'shared_grad'; }
                else { out.gradRefId = undefined; out.gradInline = def; out.mode = 'grad'; }
                if (commit) mutateNode(node, () => {}); else inv();
              })
          ]),
      fxSlider(node, 'Alpha', 0, 1, 0.01, out.alpha, (v) => `${Math.round(v * 100)}%`, (v) => { out.alpha = v; })
    );
  }
  wrap.appendChild(outGrp);

  const sh = fx.shadow;
  const shGrp = h('div', { class: 'insp-group' }, [
    h('div', { class: 'ig-title' }, [
      h('span', { text: 'Shadow' }),
      h('label', { class: 'ctrl-check' }, [
        h('input', {
          type: 'checkbox', checked: sh.enabled,
          onchange: (e) => { mutateNode(node, () => { sh.enabled = e.target.checked; }); notify('inspector'); }
        }),
        h('span', { text: 'On' })
      ])
    ])
  ]);
  if (sh.enabled) {
    shGrp.append(
      fxSlider(node, 'Offset X', -80, 80, 1, sh.dx, (v) => `${v}px`, (v) => { sh.dx = v; }),
      fxSlider(node, 'Offset Y', -80, 80, 1, sh.dy, (v) => `${v}px`, (v) => { sh.dy = v; }),
      fxSlider(node, 'Blur', 0, 60, 1, sh.blur, (v) => `${v}px`, (v) => { sh.blur = v; }),
      fxSlider(node, 'Spread', 0, 30, 1, sh.spread, (v) => `${v}px`, (v) => { sh.spread = v; }),
      h('div', { class: 'ctrl-row' }, [
        h('span', { text: 'Color' }),
        colorSwatchBtn('Shadow Color', sh.color, (c) => { sh.color = c; inv(); }, (c) => mutateNode(node, () => { sh.color = c; }))
      ]),
      fxSlider(node, 'Alpha', 0, 1, 0.01, sh.alpha, (v) => `${Math.round(v * 100)}%`, (v) => { sh.alpha = v; })
    );
  }
  wrap.appendChild(shGrp);

  const gl = fx.glow;
  const glGrp = h('div', { class: 'insp-group' }, [
    h('div', { class: 'ig-title' }, [
      h('span', { text: 'Glow' }),
      h('label', { class: 'ctrl-check' }, [
        h('input', {
          type: 'checkbox', checked: gl.enabled,
          onchange: (e) => { mutateNode(node, () => { gl.enabled = e.target.checked; }); notify('inspector'); }
        }),
        h('span', { text: 'On' })
      ])
    ])
  ]);
  if (gl.enabled) {
    glGrp.append(
      fxSlider(node, 'Radius', 1, 60, 1, gl.radius, (v) => `${v}px`, (v) => { gl.radius = v; }),
      fxSlider(node, 'Intensity', 0.1, 2, 0.05, gl.intensity, (v) => v.toFixed(2), (v) => { gl.intensity = v; }),
      h('div', { class: 'ctrl-row' }, [
        h('span', { text: 'Color' }),
        colorSwatchBtn('Glow Color', gl.color, (c) => { gl.color = c; inv(); }, (c) => mutateNode(node, () => { gl.color = c; }))
      ]),
      fxSlider(node, 'Alpha', 0, 1, 0.01, gl.alpha, (v) => `${Math.round(v * 100)}%`, (v) => { gl.alpha = v; })
    );
  }
  wrap.appendChild(glGrp);

  const wp = fx.warp;
  const wpGrp = h('div', { class: 'insp-group' }, [
    h('div', { class: 'ig-title', text: 'Warp & Blur' }),
    h('label', { class: 'ctrl-row' }, [
      h('span', { text: 'Warp Mode' }),
      h('select', { onchange: (e) => { mutateNode(node, () => { wp.mode = e.target.value; }); notify('inspector'); } },
        ['none', 'arc', 'wave', 'arch', 'bulge', 'flag', 'fisheye'].map((m) =>
          h('option', { value: m, text: m, selected: wp.mode === m })
        ))
    ]),
    wp.mode !== 'none' ? fxSlider(node, 'Strength', -1, 1, 0.02, wp.strength, (v) => v.toFixed(2), (v) => { wp.strength = v; }) : null,
    wp.mode !== 'none' ? fxSlider(node, 'Curve', -1, 1, 0.02, wp.curve, (v) => v.toFixed(2), (v) => { wp.curve = v; }) : null,
    wp.mode !== 'none' ? fxSlider(node, 'Segments', 8, 64, 2, wp.segments, (v) => `${Math.round(v)}`, (v) => { wp.segments = Math.round(v); }) : null,
    fxSlider(node, 'Blur', 0, 40, 0.5, fx.blurPx || 0, (v) => `${v}px`, (v) => { fx.blurPx = v; })
  ]);
  wrap.appendChild(wpGrp);

  return wrap;
}
