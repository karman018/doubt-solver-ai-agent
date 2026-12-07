import type { MessageVisual } from '@doubtsolver/shared';

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'marker',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'title',
]);

/**
 * Strips any unsafe scripts, event handlers, foreignObjects, or external URLs
 * from vector SVG diagrams before sending to clients.
 */
export function sanitizeSvgMarkup(rawSvg: string): string {
  let clean = rawSvg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/https?:\/\//gi, '');

  clean = clean.replace(/<\/?([a-zA-Z0-9:-]+)([^>]*)>/g, (full, tagName: string, attrs: string) => {
    if (!ALLOWED_SVG_TAGS.has(tagName)) {
      return '';
    }
    if (full.startsWith('</')) {
      return `</${tagName}>`;
    }
    const safeAttrs = attrs.replace(/\s(href|xlink:href)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
    return `<${tagName}${safeAttrs}>`;
  });

  return clean.trim();
}

export interface ConceptualSvgSpec {
  key: string;
  title: string;
  caption: string;
  altText: string;
  placementHint?: string;
  svgMarkup: string;
}

const ARROW_DEFS = `
  <defs>
    <marker id="ds-arrow-blue" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
      <path d="M0,0 L7,3 L0,6 Z" fill="#2563eb"/>
    </marker>
    <marker id="ds-arrow-red" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
      <path d="M0,0 L7,3 L0,6 Z" fill="#dc2626"/>
    </marker>
    <marker id="ds-arrow-slate" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
      <path d="M0,0 L7,3 L0,6 Z" fill="#475569"/>
    </marker>
  </defs>`;

function buildKeplerFirstLawSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 310" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kepler First Law Elliptical Orbit">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="310" rx="12" fill="#f8fafc"/>
    <ellipse cx="280" cy="155" rx="205" ry="112" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2.5"/>
    <!-- Major & minor axes -->
    <line x1="65" y1="155" x2="495" y2="155" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="5,4"/>
    <line x1="280" y1="35" x2="280" y2="275" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="5,4"/>
    <!-- Semi-major axis a -->
    <line x1="280" y1="242" x2="485" y2="242" stroke="#0f766e" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <text x="378" y="260" font-size="13" font-weight="600" fill="#0f766e" text-anchor="middle">Semi-major axis (a)</text>
    <!-- Foci: c = sqrt(205^2 - 112^2) ≈ 171 -->
    <circle cx="109" cy="155" r="17" fill="#f59e0b" stroke="#d97706" stroke-width="2"/>
    <text x="109" y="130" font-size="12" font-weight="700" fill="#b45309" text-anchor="middle">Sun (Focus F₁)</text>
    <circle cx="451" cy="155" r="4" fill="#64748b"/>
    <text x="451" y="140" font-size="11" fill="#475569" text-anchor="middle">Empty Focus F₂</text>
    <circle cx="280" cy="155" r="3.5" fill="#334155"/>
    <text x="290" y="146" font-size="11" fill="#334155">O</text>
    <!-- Perihelion & Aphelion -->
    <circle cx="75" cy="155" r="4.5" fill="#dc2626"/>
    <text x="58" y="143" font-size="11.5" font-weight="700" fill="#dc2626" text-anchor="end">P (Perihelion)</text>
    <circle cx="485" cy="155" r="4.5" fill="#1d4ed8"/>
    <text x="492" y="143" font-size="11.5" font-weight="700" fill="#1d4ed8">A (Aphelion)</text>
    <!-- Planet + velocity vector -->
    <circle cx="348" cy="50" r="8.5" fill="#2563eb" stroke="#1e40af" stroke-width="1.5"/>
    <line x1="348" y1="50" x2="294" y2="39" stroke="#dc2626" stroke-width="2" marker-end="url(#ds-arrow-red)"/>
    <text x="366" y="42" font-size="12" font-weight="700" fill="#1e3a8a">Planet</text>
    <text x="296" y="29" font-size="11" font-weight="600" fill="#dc2626">v</text>
    <line x1="122" y1="145" x2="341" y2="54" stroke="#0284c7" stroke-width="1.5" stroke-dasharray="4,3"/>
    <text x="235" y="92" font-size="12" font-weight="600" fill="#0369a1">r</text>
    <!-- Semi-minor axis label -->
    <text x="266" y="102" font-size="12" font-weight="600" fill="#475569">b</text>
  </svg>`);

  return {
    key: 'kepler_first_law',
    title: "Kepler's First Law — Elliptical Orbit Geometry",
    caption: 'Planet moves in an ellipse with the Sun situated at focus F₁; P is nearest (Perihelion) and A is farthest (Aphelion).',
    altText: 'Original conceptual diagram showing an elliptical orbit with Sun at focus F1, empty focus F2, center O, semi-major axis a, semi-minor axis b, perihelion P, and aphelion A.',
    placementHint: 'first law|law of orbits|ellipse',
    svgMarkup: svg,
  };
}

function buildKeplerSecondLawSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 310" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kepler Second Law Equal Areas">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="310" rx="12" fill="#f8fafc"/>
    <ellipse cx="280" cy="155" rx="205" ry="112" fill="#ffffff" stroke="#1d4ed8" stroke-width="2.2"/>
    <!-- Sector near Perihelion (large arc angle, short r): roughly angles 145 deg to 215 deg around cx=280,cy=155 -->
    <path d="M 115 155 L 92 98 A 205 112 0 0 0 92 212 Z" fill="#fef3c7" stroke="#d97706" stroke-width="1.8"/>
    <!-- Sector near Aphelion (small arc angle, long r) -->
    <path d="M 115 155 L 481 131 A 205 112 0 0 1 481 179 Z" fill="#dbeafe" stroke="#2563eb" stroke-width="1.8"/>
    <!-- Sun at Focus F1 -->
    <circle cx="115" cy="155" r="15" fill="#f59e0b" stroke="#b45309" stroke-width="2"/>
    <text x="115" y="188" font-size="11.5" font-weight="700" fill="#92400e" text-anchor="middle">Sun (F₁)</text>
    <!-- Arc arrows & speed labels -->
    <line x1="92" y1="98" x2="108" y2="75" stroke="#dc2626" stroke-width="2.2" marker-end="url(#ds-arrow-red)"/>
    <text x="64" y="76" font-size="12" font-weight="700" fill="#dc2626">Faster (vₚ)</text>
    <text x="60" y="159" font-size="12" font-weight="700" fill="#b45309" text-anchor="end">Area ΔA₁</text>
    <text x="60" y="174" font-size="10.5" fill="#92400e" text-anchor="end">(in time Δt)</text>

    <line x1="481" y1="179" x2="485" y2="156" stroke="#1d4ed8" stroke-width="2" marker-end="url(#ds-arrow-blue)"/>
    <text x="492" y="142" font-size="12" font-weight="700" fill="#1d4ed8">Slower (vₐ)</text>
    <text x="355" y="159" font-size="12" font-weight="700" fill="#1e40af" text-anchor="middle">Area ΔA₂ = ΔA₁</text>
    <text x="355" y="174" font-size="10.5" fill="#1d4ed8" text-anchor="middle">(same time Δt)</text>

    <text x="280" y="292" font-size="12.5" font-weight="700" fill="#0f172a" text-anchor="middle">dA / dt = L / (2m) = constant (Conservation of Angular Momentum)</text>
  </svg>`);

  return {
    key: 'kepler_second_law',
    title: "Kepler's Second Law — Law of Equal Areas",
    caption: 'Radius vector sweeps out equal areas (ΔA₁ = ΔA₂) in equal time intervals Δt; the planet moves fastest near the Sun.',
    altText: 'Original conceptual diagram showing shaded elliptical orbit sectors of equal area near perihelion (wider arc, shorter radius, higher speed) and near aphelion (narrower arc, longer radius, lower speed).',
    placementHint: 'second law|law of areas|equal area|shaded area',
    svgMarkup: svg,
  };
}

function buildKeplerThirdLawSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Kepler Third Law T squared proportional to a cubed">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="300" rx="12" fill="#f8fafc"/>
    <!-- Left panel: Dual concentric/nested orbits -->
    <ellipse cx="165" cy="145" rx="125" ry="96" fill="none" stroke="#2563eb" stroke-width="2.2"/>
    <ellipse cx="150" cy="145" rx="70" ry="52" fill="none" stroke="#0d9488" stroke-width="2.2" stroke-dasharray="5,3"/>
    <circle cx="132" cy="145" r="14" fill="#f59e0b" stroke="#b45309" stroke-width="2"/>
    <text x="132" y="174" font-size="11" font-weight="700" fill="#92400e" text-anchor="middle">Sun</text>
    <circle cx="220" cy="145" r="6" fill="#0f766e"/>
    <text x="224" y="135" font-size="11" font-weight="700" fill="#0f766e">a₁, T₁</text>
    <circle cx="290" cy="145" r="7.5" fill="#1d4ed8"/>
    <text x="256" y="64" font-size="11.5" font-weight="700" fill="#1d4ed8">Outer Orbit: a₂, T₂</text>
    <line x1="165" y1="145" x2="290" y2="145" stroke="#64748b" stroke-width="1.2" stroke-dasharray="3,3"/>
    <text x="165" y="268" font-size="11.5" font-weight="600" fill="#334155" text-anchor="middle">Larger semi-major axis a ⇒ longer period T</text>

    <!-- Right panel: T^2 vs a^3 straight line proportionality -->
    <line x1="345" y1="230" x2="525" y2="230" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <line x1="345" y1="230" x2="345" y2="48" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <line x1="345" y1="230" x2="505" y2="70" stroke="#dc2626" stroke-width="2.8"/>
    <circle cx="400" cy="175" r="4.5" fill="#0f766e"/>
    <text x="408" y="182" font-size="11" fill="#0f766e" font-weight="600">(a₁³, T₁²)</text>
    <circle cx="470" cy="105" r="4.5" fill="#1d4ed8"/>
    <text x="458" y="92" font-size="11" fill="#1d4ed8" font-weight="600" text-anchor="end">(a₂³, T₂²)</text>
    <text x="440" y="252" font-size="12.5" font-weight="700" fill="#1e293b" text-anchor="middle">a³</text>
    <text x="333" y="55" font-size="12.5" font-weight="700" fill="#1e293b" text-anchor="end">T²</text>
    <text x="435" y="34" font-size="13" font-weight="700" fill="#dc2626" text-anchor="middle">T² ∝ a³ (Linear Slope = 4π²/GM)</text>
  </svg>`);

  return {
    key: 'kepler_third_law',
    title: "Kepler's Third Law — T² vs a³ Scaling",
    caption: 'Square of orbital period T² is directly proportional to the cube of the semi-major axis a³ (nested orbits and linear T²–a³ graph).',
    altText: 'Original conceptual diagram showing inner orbit (a1, T1) vs outer orbit (a2, T2) alongside a linear T-squared versus a-cubed proportionality plot.',
    placementHint: 'third law|law of periods|t\\^2|t²',
    svgMarkup: svg,
  };
}

function buildPerihelionAphelionSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 280" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Perihelion and Aphelion Distance Comparison">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="280" rx="12" fill="#f8fafc"/>
    <ellipse cx="280" cy="130" rx="200" ry="102" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2.4"/>
    <!-- Major axis -->
    <line x1="80" y1="130" x2="480" y2="130" stroke="#64748b" stroke-width="1.3" stroke-dasharray="4,4"/>
    <!-- Center O (280) and Sun F1 (130) => focus offset ae = 150 -->
    <circle cx="130" cy="130" r="16" fill="#f59e0b" stroke="#b45309" stroke-width="2"/>
    <text x="130" y="103" font-size="11.5" font-weight="700" fill="#92400e" text-anchor="middle">Sun (F₁)</text>
    <circle cx="280" cy="130" r="4" fill="#334155"/>
    <text x="280" y="118" font-size="11" font-weight="600" fill="#334155" text-anchor="middle">Center O</text>

    <!-- Perihelion P (80) -->
    <circle cx="80" cy="130" r="7" fill="#dc2626"/>
    <text x="72" y="114" font-size="12" font-weight="700" fill="#dc2626" text-anchor="middle">Perihelion (P)</text>
    <line x1="80" y1="175" x2="130" y2="175" stroke="#dc2626" stroke-width="2"/>
    <text x="105" y="192" font-size="11.5" font-weight="700" fill="#dc2626" text-anchor="middle">r_min = a(1 - e)</text>

    <!-- Aphelion A (480) -->
    <circle cx="480" cy="130" r="7" fill="#1d4ed8"/>
    <text x="482" y="114" font-size="12" font-weight="700" fill="#1d4ed8" text-anchor="middle">Aphelion (A)</text>
    <line x1="130" y1="208" x2="480" y2="208" stroke="#1d4ed8" stroke-width="2" marker-start="url(#ds-arrow-blue)" marker-end="url(#ds-arrow-blue)"/>
    <text x="305" y="226" font-size="11.5" font-weight="700" fill="#1d4ed8" text-anchor="middle">r_max = a(1 + e)   [Sun to Aphelion]</text>

    <line x1="130" y1="152" x2="280" y2="152" stroke="#0f766e" stroke-width="1.6"/>
    <text x="205" y="166" font-size="11" font-weight="600" fill="#0f766e" text-anchor="middle">Offset = ae</text>
    <text x="280" y="262" font-size="11.5" font-weight="600" fill="#0f172a" text-anchor="middle">Closest point P has maximum speed; farthest point A has minimum speed</text>
  </svg>`);

  return {
    key: 'perihelion_aphelion',
    title: 'Perihelion vs Aphelion in an Elliptical Orbit',
    caption: 'Comparison of minimum orbital distance r_min = a(1 - e) at Perihelion and maximum orbital distance r_max = a(1 + e) at Aphelion.',
    altText: 'Original conceptual diagram comparing Perihelion P closest to the Sun and Aphelion A farthest from the Sun along the major axis.',
    placementHint: 'perihelion|aphelion|closest|farthest',
    svgMarkup: svg,
  };
}

function buildGravityVsRadiusSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 540 280" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Acceleration due to gravity g vs distance r from Earth center">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="540" height="280" rx="12" fill="#f8fafc"/>
    <line x1="80" y1="225" x2="490" y2="225" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <line x1="80" y1="225" x2="80" y2="35" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <!-- Inside r <= R: straight line -->
    <line x1="80" y1="225" x2="210" y2="75" stroke="#0f766e" stroke-width="3"/>
    <!-- Surface R dotted marker -->
    <line x1="210" y1="75" x2="210" y2="225" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4,4"/>
    <circle cx="210" cy="75" r="5" fill="#dc2626"/>
    <!-- Outside r > R: 1/r^2 decay curve -->
    <path d="M 210 75 Q 280 165 470 212" fill="none" stroke="#2563eb" stroke-width="3"/>
    <text x="128" y="135" font-size="12" font-weight="700" fill="#0f766e">g ∝ r (r &lt; R)</text>
    <text x="330" y="135" font-size="12" font-weight="700" fill="#2563eb">g ∝ 1/r² (r &gt; R)</text>
    <text x="220" y="68" font-size="11.5" font-weight="700" fill="#dc2626">Surface g₀ (r = R)</text>
    <text x="210" y="244" font-size="12" font-weight="700" fill="#1e293b" text-anchor="middle">r = R</text>
    <text x="485" y="245" font-size="12" font-weight="700" fill="#1e293b">r</text>
    <text x="68" y="45" font-size="12" font-weight="700" fill="#1e293b" text-anchor="end">g(r)</text>
  </svg>`);

  return {
    key: 'gravity_variation',
    title: 'Variation of Acceleration Due to Gravity g(r)',
    caption: 'Gravity increases linearly from center (g ∝ r) up to the surface R, then decreases as 1/r² outside.',
    altText: 'Graph showing gravitational acceleration g rising linearly inside radius R and falling as 1/r^2 outside R.',
    placementHint: 'variation|depth|altitude|shell|center',
    svgMarkup: svg,
  };
}

function buildProjectileMotionSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 540 270" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Projectile Motion Trajectory">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="540" height="270" rx="12" fill="#f8fafc"/>
    <line x1="55" y1="220" x2="495" y2="220" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <line x1="75" y1="230" x2="75" y2="40" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <path d="M 75 220 Q 260 10 445 220" fill="none" stroke="#2563eb" stroke-width="3"/>
    <line x1="260" y1="115" x2="260" y2="220" stroke="#0f766e" stroke-width="1.6" stroke-dasharray="4,4"/>
    <text x="268" y="170" font-size="12" font-weight="700" fill="#0f766e">Max Height H</text>
    <line x1="75" y1="220" x2="145" y2="148" stroke="#dc2626" stroke-width="2.4" marker-end="url(#ds-arrow-red)"/>
    <text x="148" y="144" font-size="12" font-weight="700" fill="#dc2626">u</text>
    <text x="115" y="210" font-size="12" font-weight="600" fill="#b45309">θ</text>
    <text x="260" y="244" font-size="12" font-weight="700" fill="#1e293b" text-anchor="middle">Horizontal Range R = u²sin(2θ)/g</text>
  </svg>`);

  return {
    key: 'projectile_motion',
    title: 'Parabolic Projectile Trajectory',
    caption: 'Projectile launched with velocity u at angle θ reaches max height H and horizontal range R under downward gravity g.',
    altText: 'Original conceptual diagram showing a parabolic projectile path with initial velocity u, angle theta, height H, and range R.',
    placementHint: 'projectile|trajectory|parabolic|range',
    svgMarkup: svg,
  };
}

function buildInclinedPlaneFbdSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 520 280" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Free Body Diagram on an Inclined Plane">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="520" height="280" rx="12" fill="#f8fafc"/>
    <polygon points="80,230 430,230 430,85" fill="#e2e8f0" stroke="#475569" stroke-width="2"/>
    <g transform="translate(275,149) rotate(-22.5)">
      <rect x="-26" y="-36" width="52" height="36" rx="4" fill="#93c5fd" stroke="#1d4ed8" stroke-width="2"/>
      <text x="0" y="-14" font-size="13" font-weight="700" fill="#1e3a8a" text-anchor="middle">m</text>
      <line x1="0" y1="-36" x2="0" y2="-92" stroke="#0f766e" stroke-width="2.2" marker-end="url(#ds-arrow-slate)"/>
      <text x="10" y="-82" font-size="12" font-weight="700" fill="#0f766e">N = mg cosθ</text>
      <line x1="-26" y1="-18" x2="-88" y2="-18" stroke="#dc2626" stroke-width="2.2" marker-end="url(#ds-arrow-red)"/>
      <text x="-90" y="-26" font-size="11.5" font-weight="700" fill="#dc2626" text-anchor="end">mg sinθ</text>
    </g>
    <line x1="282" y1="132" x2="282" y2="215" stroke="#1e293b" stroke-width="2.2" marker-end="url(#ds-arrow-slate)"/>
    <text x="292" y="205" font-size="12" font-weight="700" fill="#1e293b">mg</text>
    <text x="148" y="220" font-size="12.5" font-weight="700" fill="#334155">θ</text>
  </svg>`);

  return {
    key: 'inclined_plane',
    title: 'Free Body Diagram on Inclined Plane',
    caption: 'Block of mass m on incline θ resolving weight mg into normal balance mg cosθ and down-slope force mg sinθ.',
    altText: 'Original conceptual free-body diagram showing mass m on an inclined plane with normal force N, weight mg, and component mg sin theta.',
    placementHint: 'incline|inclined plane|free body|fbd',
    svgMarkup: svg,
  };
}

function buildConvexLensRaySvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 540 270" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Convex Lens Ray Diagram">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="540" height="270" rx="12" fill="#f8fafc"/>
    <line x1="30" y1="145" x2="510" y2="145" stroke="#475569" stroke-width="1.6"/>
    <path d="M 270 40 Q 294 145 270 250 Q 246 145 270 40 Z" fill="#dbeafe" stroke="#2563eb" stroke-width="2"/>
    <circle cx="195" cy="145" r="3" fill="#334155"/><text x="195" y="162" font-size="11" text-anchor="middle">F₁</text>
    <circle cx="345" cy="145" r="3" fill="#334155"/><text x="345" y="162" font-size="11" text-anchor="middle">F₂</text>
    <circle cx="120" cy="145" r="3" fill="#334155"/><text x="120" y="162" font-size="11" text-anchor="middle">2F₁</text>
    <circle cx="420" cy="145" r="3" fill="#334155"/><text x="420" y="162" font-size="11" text-anchor="middle">2F₂</text>
    <!-- Object -->
    <line x1="145" y1="145" x2="145" y2="85" stroke="#0f766e" stroke-width="2.5" marker-end="url(#ds-arrow-slate)"/>
    <text x="140" y="78" font-size="11.5" font-weight="700" fill="#0f766e" text-anchor="middle">Object</text>
    <!-- Rays -->
    <line x1="145" y1="85" x2="270" y2="85" stroke="#dc2626" stroke-width="1.8"/>
    <line x1="270" y1="85" x2="455" y2="233" stroke="#dc2626" stroke-width="1.8"/>
    <line x1="145" y1="85" x2="455" y2="235" stroke="#2563eb" stroke-width="1.8"/>
    <!-- Real inverted image -->
    <line x1="455" y1="145" x2="455" y2="225" stroke="#7c3aed" stroke-width="2.5" marker-end="url(#ds-arrow-red)"/>
    <text x="462" y="218" font-size="11.5" font-weight="700" fill="#7c3aed">Image</text>
  </svg>`);

  return {
    key: 'lens_ray_diagram',
    title: 'Convex Lens Ray Formation',
    caption: 'Parallel ray refracts through focal point F₂ while central optical ray passes undeviated to form an inverted image.',
    altText: 'Original conceptual ray diagram for a convex lens showing optical axis, F1, 2F1, F2, 2F2, object, light rays, and inverted image.',
    placementHint: 'convex lens|ray diagram|focal point|inverted image',
    svgMarkup: svg,
  };
}

function buildReactionEnergySvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 290" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Reaction Activation Energy Profile">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="290" rx="12" fill="#f8fafc"/>
    <line x1="70" y1="235" x2="510" y2="235" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <line x1="70" y1="235" x2="70" y2="35" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <!-- Uncatalyzed curve -->
    <path d="M 90 135 L 155 135 C 205 135, 225 48, 275 48 C 325 48, 345 198, 405 198 L 485 198" fill="none" stroke="#dc2626" stroke-width="2.6"/>
    <!-- Catalyzed curve -->
    <path d="M 155 135 C 205 135, 225 92, 275 92 C 325 92, 345 198, 405 198" fill="none" stroke="#0d9488" stroke-width="2.4" stroke-dasharray="6,4"/>
    <!-- Guides -->
    <line x1="155" y1="135" x2="465" y2="135" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="4,4"/>
    <line x1="275" y1="48" x2="275" y2="135" stroke="#dc2626" stroke-width="1.6" marker-start="url(#ds-arrow-red)" marker-end="url(#ds-arrow-red)"/>
    <line x1="390" y1="135" x2="390" y2="198" stroke="#2563eb" stroke-width="1.8" marker-end="url(#ds-arrow-blue)"/>
    <text x="122" y="124" font-size="11.5" font-weight="700" fill="#1e293b" text-anchor="middle">Reactants (R)</text>
    <text x="445" y="187" font-size="11.5" font-weight="700" fill="#1e293b" text-anchor="middle">Products (P)</text>
    <text x="275" y="36" font-size="11.5" font-weight="700" fill="#dc2626" text-anchor="middle">Activated Complex (Eₐ without catalyst)</text>
    <text x="275" y="114" font-size="11" font-weight="700" fill="#0f766e" text-anchor="middle">Lower Eₐ (with catalyst)</text>
    <text x="415" y="170" font-size="11.5" font-weight="700" fill="#2563eb">ΔH &lt; 0</text>
    <text x="290" y="258" font-size="12" font-weight="700" fill="#1e293b" text-anchor="middle">Reaction Coordinate</text>
    <text x="58" y="45" font-size="12" font-weight="700" fill="#1e293b" text-anchor="end">Energy</text>
  </svg>`);

  return {
    key: 'reaction_activation_energy',
    title: 'Reaction Coordinate & Activation Energy (Eₐ)',
    caption: 'Potential energy pathway from reactants to products showing transition-state activation energy Eₐ and how a catalyst lowers the barrier without changing ΔH.',
    altText: 'Original conceptual energy profile diagram showing reactants, transition state activation energy Ea with and without catalyst, enthalpy change delta H, and products.',
    placementHint: 'activation|catalyst|enthalpy|reaction',
    svgMarkup: svg,
  };
}

function buildGalvanicCellSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 285" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Galvanic Electrochemical Cell">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="285" rx="12" fill="#f8fafc"/>
    <!-- Beakers -->
    <rect x="65" y="115" width="150" height="125" rx="6" fill="#e0f2fe" stroke="#334155" stroke-width="2"/>
    <rect x="345" y="115" width="150" height="125" rx="6" fill="#dbeafe" stroke="#334155" stroke-width="2"/>
    <!-- Electrodes -->
    <rect x="105" y="75" width="22" height="125" rx="2" fill="#94a3b8" stroke="#334155" stroke-width="1.5"/>
    <rect x="433" y="75" width="22" height="125" rx="2" fill="#d97706" stroke="#92400e" stroke-width="1.5"/>
    <!-- Salt bridge -->
    <path d="M 185 155 L 185 75 Q 185 60 200 60 L 360 60 Q 375 60 375 75 L 375 155" fill="none" stroke="#cbd5e1" stroke-width="18" stroke-linecap="round"/>
    <path d="M 185 155 L 185 75 Q 185 60 200 60 L 360 60 Q 375 60 375 75 L 375 155" fill="none" stroke="#64748b" stroke-width="1.6"/>
    <!-- External wire + electron flow -->
    <polyline points="116,75 116,32 444,32 444,75" fill="none" stroke="#1e293b" stroke-width="2"/>
    <circle cx="280" cy="32" r="14" fill="#ffffff" stroke="#1d4ed8" stroke-width="2"/>
    <text x="280" y="36" font-size="11.5" font-weight="700" fill="#1d4ed8" text-anchor="middle">V</text>
    <line x1="170" y1="24" x2="235" y2="24" stroke="#dc2626" stroke-width="2" marker-end="url(#ds-arrow-red)"/>
    <text x="202" y="17" font-size="11" font-weight="700" fill="#dc2626" text-anchor="middle">e⁻ flow</text>
    <text x="280" y="64" font-size="11" font-weight="700" fill="#334155" text-anchor="middle">Salt Bridge (KCl)</text>
    <text x="116" y="220" font-size="11.5" font-weight="700" fill="#0f172a" text-anchor="middle">Zn Anode (-)</text>
    <text x="444" y="220" font-size="11.5" font-weight="700" fill="#7c2d12" text-anchor="middle">Cu Cathode (+)</text>
    <text x="140" y="262" font-size="11" font-weight="600" fill="#334155" text-anchor="middle">Oxidation: Zn → Zn²⁺ + 2e⁻</text>
    <text x="420" y="262" font-size="11" font-weight="600" fill="#1e40af" text-anchor="middle">Reduction: Cu²⁺ + 2e⁻ → Cu</text>
  </svg>`);

  return {
    key: 'galvanic_cell',
    title: 'Galvanic (Daniell) Electrochemical Cell',
    caption: 'Oxidation occurs at the Zn anode (-), releasing electrons through the external circuit to the Cu cathode (+) while the salt bridge maintains ion neutrality.',
    altText: 'Original conceptual diagram of a galvanic Daniell cell with Zn anode, Cu cathode, electron flow arrow, voltmeter, and KCl salt bridge.',
    placementHint: 'anode|cathode|salt bridge|galvanic|daniell|electrochemical',
    svgMarkup: svg,
  };
}

function buildDerivativeTangentSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 540 285" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Derivative as Tangent Slope">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="540" height="285" rx="12" fill="#f8fafc"/>
    <line x1="65" y1="230" x2="495" y2="230" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <line x1="85" y1="245" x2="85" y2="35" stroke="#334155" stroke-width="2" marker-end="url(#ds-arrow-slate)"/>
    <!-- Curve y = f(x) -->
    <path d="M 110 212 Q 260 198 445 55" fill="none" stroke="#2563eb" stroke-width="2.8"/>
    <!-- Tangent line at P(245, 164) -->
    <line x1="150" y1="224" x2="365" y2="88" stroke="#dc2626" stroke-width="2.2"/>
    <!-- Secant P -> Q -->
    <line x1="245" y1="164" x2="375" y2="96" stroke="#0d9488" stroke-width="1.8" stroke-dasharray="5,4"/>
    <line x1="245" y1="164" x2="375" y2="164" stroke="#64748b" stroke-width="1.2" stroke-dasharray="3,3"/>
    <line x1="375" y1="164" x2="375" y2="96" stroke="#64748b" stroke-width="1.2" stroke-dasharray="3,3"/>
    <circle cx="245" cy="164" r="5" fill="#dc2626"/>
    <circle cx="375" cy="96" r="5" fill="#0d9488"/>
    <text x="235" y="150" font-size="11.5" font-weight="700" fill="#dc2626" text-anchor="end">P(x, f(x))</text>
    <text x="383" y="92" font-size="11.5" font-weight="700" fill="#0f766e">Q(x+h, f(x+h))</text>
    <text x="310" y="180" font-size="11" fill="#475569" text-anchor="middle">Δx = h → 0</text>
    <text x="382" y="135" font-size="11" fill="#475569">Δy</text>
    <text x="165" y="75" font-size="12" font-weight="700" fill="#dc2626">Tangent slope = f'(x)</text>
    <text x="452" y="65" font-size="12" font-weight="700" fill="#1d4ed8">y = f(x)</text>
  </svg>`);

  return {
    key: 'derivative_tangent',
    title: 'Geometric Meaning of Derivative — Secant to Tangent',
    caption: 'As Δx = h → 0, secant PQ converges to the tangent line at P, whose slope equals the derivative f\'(x) = dy/dx.',
    altText: 'Original conceptual calculus graph showing curve y = f(x), secant line PQ, tangent line at P, and delta x approaching zero.',
    placementHint: 'derivative|tangent|secant|slope|calculus|differentiation',
    svgMarkup: svg,
  };
}

function buildChloroplastPhotosynthesisSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 285" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Chloroplast Photosynthesis Structure">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="285" rx="12" fill="#f8fafc"/>
    <!-- Chloroplast double membrane -->
    <ellipse cx="280" cy="145" rx="235" ry="105" fill="#dcfce7" stroke="#15803d" stroke-width="3"/>
    <ellipse cx="280" cy="145" rx="224" ry="94" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.6"/>
    <!-- Grana thylakoid stacks (Left) -->
    <rect x="115" y="110" width="75" height="16" rx="5" fill="#16a34a" stroke="#14532d" stroke-width="1.2"/>
    <rect x="115" y="130" width="75" height="16" rx="5" fill="#16a34a" stroke="#14532d" stroke-width="1.2"/>
    <rect x="115" y="150" width="75" height="16" rx="5" fill="#16a34a" stroke="#14532d" stroke-width="1.2"/>
    <rect x="115" y="170" width="75" height="16" rx="5" fill="#16a34a" stroke="#14532d" stroke-width="1.2"/>
    <text x="152" y="98" font-size="11.5" font-weight="700" fill="#14532d" text-anchor="middle">Thylakoid (Granum)</text>
    <text x="152" y="205" font-size="10.5" font-weight="600" fill="#15803d" text-anchor="middle">Light Reactions (H₂O → O₂)</text>
    <!-- Energy shuttle -->
    <line x1="196" y1="125" x2="295" y2="125" stroke="#dc2626" stroke-width="2" marker-end="url(#ds-arrow-red)"/>
    <text x="246" y="116" font-size="11" font-weight="700" fill="#dc2626" text-anchor="middle">ATP + NADPH</text>
    <line x1="295" y1="168" x2="196" y2="168" stroke="#2563eb" stroke-width="2" marker-end="url(#ds-arrow-blue)"/>
    <text x="246" y="184" font-size="11" font-weight="700" fill="#1d4ed8" text-anchor="middle">ADP + NADP⁺</text>
    <!-- Calvin Cycle in Stroma (Right) -->
    <circle cx="378" cy="145" r="46" fill="#fef3c7" stroke="#d97706" stroke-width="2" stroke-dasharray="5,3"/>
    <text x="378" y="140" font-size="11.5" font-weight="700" fill="#92400e" text-anchor="middle">Calvin Cycle</text>
    <text x="378" y="156" font-size="10.5" fill="#78350f" text-anchor="middle">(in Stroma: CO₂ → Glucose)</text>
    <text x="280" y="272" font-size="11.5" font-weight="600" fill="#0f172a" text-anchor="middle">Outer &amp; Inner Membranes enclose the Stroma and chlorophyll-rich Thylakoid Grana</text>
  </svg>`);

  return {
    key: 'chloroplast_photosynthesis',
    title: 'Chloroplast Structure & Photosynthesis Pathways',
    caption: 'Light-dependent reactions occur on thylakoid membranes (grana) producing ATP and NADPH to drive CO₂ fixation in the Calvin cycle inside the stroma.',
    altText: 'Original conceptual biology diagram of a chloroplast with outer membrane, inner membrane, stroma, stacked thylakoid granum, ATP/NADPH cycle, and Calvin cycle.',
    placementHint: 'chloroplast|thylakoid|stroma|photosynthesis|calvin',
    svgMarkup: svg,
  };
}

function buildOpticalPrismSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 280" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Triangular Optical Prism Refraction and Dispersion">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="280" rx="12" fill="#f8fafc"/>
    <!-- Glass prism triangle A-B-C -->
    <polygon points="270,42 175,218 365,218" fill="#e0f2fe" stroke="#0284c7" stroke-width="2.4"/>
    <text x="270" y="34" font-size="12" font-weight="700" fill="#0369a1" text-anchor="middle">A (Prism Angle)</text>
    <text x="166" y="232" font-size="11.5" font-weight="700" fill="#0369a1" text-anchor="end">B</text>
    <text x="374" y="232" font-size="11.5" font-weight="700" fill="#0369a1">C</text>
    <!-- Incident ray + extended line for angle of deviation delta -->
    <line x1="70" y1="175" x2="215" y2="144" stroke="#1e293b" stroke-width="2.4" marker-end="url(#ds-arrow-slate)"/>
    <line x1="215" y1="144" x2="380" y2="108" stroke="#94a3b8" stroke-width="1.3" stroke-dasharray="5,4"/>
    <text x="122" y="152" font-size="11.5" font-weight="700" fill="#1e293b" text-anchor="middle">Incident Ray</text>
    <!-- Refracted rays inside prism (Dispersion into Red and Violet) -->
    <line x1="215" y1="144" x2="322" y2="140" stroke="#dc2626" stroke-width="2.2"/>
    <line x1="215" y1="144" x2="335" y2="164" stroke="#7c3aed" stroke-width="2.2"/>
    <!-- Emergent rays toward base BC -->
    <line x1="322" y1="140" x2="475" y2="176" stroke="#dc2626" stroke-width="2.4" marker-end="url(#ds-arrow-red)"/>
    <line x1="335" y1="164" x2="468" y2="225" stroke="#7c3aed" stroke-width="2.4" marker-end="url(#ds-arrow-blue)"/>
    <!-- Labels -->
    <text x="482" y="180" font-size="11.5" font-weight="700" fill="#dc2626">Red (least deviated)</text>
    <text x="475" y="228" font-size="11.5" font-weight="700" fill="#7c3aed">Violet (most deviated)</text>
    <text x="392" y="128" font-size="11" font-weight="700" fill="#b45309">Angle of Deviation (δ)</text>
    <text x="270" y="260" font-size="11.5" font-weight="600" fill="#0f172a" text-anchor="middle">Light bends twice toward the prism base and splits into spectrum colors (Dispersion)</text>
  </svg>`);

  return {
    key: 'optical_prism',
    title: 'Optical Prism — Refraction & Dispersion',
    caption: 'Incident white light refracts at both faces of a triangular glass prism toward its base, splitting into spectral colors with net deviation δ.',
    altText: 'Original conceptual optics diagram showing triangular glass prism ABC, incident ray, internal refraction, dispersion into red and violet emergent rays, and angle of deviation delta.',
    placementHint: 'prism|prizm|dispersion|deviation|emergent',
    svgMarkup: svg,
  };
}

function buildNeuronSynapseSvg(): ConceptualSvgSpec {
  const svg = sanitizeSvgMarkup(`<svg viewBox="0 0 560 270" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Neuron Structure and Impulse Direction">
    ${ARROW_DEFS}
    <rect x="0" y="0" width="560" height="270" rx="12" fill="#f8fafc"/>
    <!-- Soma (cell body) + nucleus -->
    <circle cx="120" cy="135" r="34" fill="#dbeafe" stroke="#1d4ed8" stroke-width="2.2"/>
    <circle cx="120" cy="135" r="11" fill="#1e40af"/>
    <!-- Dendrites -->
    <polyline points="88,125 52,95" fill="none" stroke="#1d4ed8" stroke-width="2.2"/>
    <polyline points="86,138 45,140" fill="none" stroke="#1d4ed8" stroke-width="2.2"/>
    <polyline points="92,155 56,185" fill="none" stroke="#1d4ed8" stroke-width="2.2"/>
    <text x="54" y="84" font-size="11.5" font-weight="700" fill="#1e3a8a" text-anchor="middle">Dendrites</text>
    <text x="120" y="186" font-size="11.5" font-weight="700" fill="#1e3a8a" text-anchor="middle">Cell Body</text>
    <!-- Axon + Myelin sheaths -->
    <line x1="154" y1="135" x2="435" y2="135" stroke="#334155" stroke-width="4"/>
    <rect x="180" y="121" width="55" height="28" rx="9" fill="#fde68a" stroke="#d97706" stroke-width="1.6"/>
    <rect x="255" y="121" width="55" height="28" rx="9" fill="#fde68a" stroke="#d97706" stroke-width="1.6"/>
    <rect x="330" y="121" width="55" height="28" rx="9" fill="#fde68a" stroke="#d97706" stroke-width="1.6"/>
    <text x="282" y="108" font-size="11.5" font-weight="700" fill="#b45309" text-anchor="middle">Myelin Sheath (Nodes of Ranvier)</text>
    <!-- Axon terminals -->
    <polyline points="435,135 480,105" fill="none" stroke="#334155" stroke-width="2"/>
    <polyline points="435,135 488,135" fill="none" stroke="#334155" stroke-width="2"/>
    <polyline points="435,135 480,165" fill="none" stroke="#334155" stroke-width="2"/>
    <circle cx="484" cy="105" r="5" fill="#0f766e"/>
    <circle cx="492" cy="135" r="5" fill="#0f766e"/>
    <circle cx="484" cy="165" r="5" fill="#0f766e"/>
    <text x="485" y="188" font-size="11.5" font-weight="700" fill="#0f766e" text-anchor="middle">Axon Terminals</text>
    <!-- Impulse direction -->
    <line x1="185" y1="215" x2="425" y2="215" stroke="#dc2626" stroke-width="2.4" marker-end="url(#ds-arrow-red)"/>
    <text x="305" y="236" font-size="12" font-weight="700" fill="#dc2626" text-anchor="middle">Direction of Nerve Impulse (Action Potential)</text>
  </svg>`);

  return {
    key: 'neuron_structure',
    title: 'Neuron Structure & Nerve Impulse Conduction',
    caption: 'Dendrites receive signals toward the cell body, which conducts action potentials along the myelinated axon to synaptic axon terminals.',
    altText: 'Original conceptual biology diagram of a neuron with dendrites, cell body, nucleus, myelin sheath, nodes of Ranvier, axon terminals, and impulse arrow.',
    placementHint: 'neuron|axon|dendrite|myelin|synapse|nerve impulse',
    svgMarkup: svg,
  };
}

interface ConceptualEntry {
  matches: (q: string, subject: string) => boolean;
  build: () => ConceptualSvgSpec;
}

const CONCEPTUAL_SVG_REGISTRY: ConceptualEntry[] = [
  {
    matches: (q) => /\b(perihelion|aphelion|closest|farthest|ઉપસૂર|અપસૂર)\b/i.test(q),
    build: buildPerihelionAphelionSvg,
  },
  {
    matches: (q) =>
      /\b(1st|first|orbit|ellipse|elliptical|પહેલો|પ્રથમ|pahelo|pahilo|three laws|3 laws|all laws)\b/i.test(q) &&
      /kepler|કેપલર|orbit|ellipse|planet/i.test(q),
    build: buildKeplerFirstLawSvg,
  },
  {
    matches: (q) =>
      /\b(2nd|second|area|equal area|areal|બીજો|bijo|kshetrafal|ક્ષેત્રફળ|three laws|3 laws|all laws)\b/i.test(q) &&
      /kepler|કેપલર|orbit|planet|swept/i.test(q),
    build: buildKeplerSecondLawSvg,
  },
  {
    matches: (q) =>
      (/\b(3rd|third|period|harmonic|t\^2|a\^3|ત્રીજો|trijo|આવર્તકાળ|three laws|3 laws|all laws)\b/i.test(q) &&
        /kepler|કેપલર|orbit|planet/i.test(q)) ||
      /ત્રણેય નિયમો|ત્રણ નિયમો/i.test(q),
    build: buildKeplerThirdLawSvg,
  },
  {
    matches: (q) =>
      /gravity|gravitation|ગુરુત્વાકર્ષણ|variation of g|depth|altitude/i.test(q) &&
      /graph|curve|diagram|visual|plot|depth|altitude|variation|center/i.test(q),
    build: buildGravityVsRadiusSvg,
  },
  {
    matches: (q) => /projectile|trajectory|parabolic|પ્રક્ષિપ્ત/i.test(q),
    build: buildProjectileMotionSvg,
  },
  {
    matches: (q) => /inclined plane|free body|fbd|ઢાળ/i.test(q),
    build: buildInclinedPlaneFbdSvg,
  },
  {
    matches: (q) => /convex lens|concave mirror|ray diagram|લેન્સ|અરીસો/i.test(q),
    build: buildConvexLensRaySvg,
  },
  {
    matches: (q) => /\b(prism|prizm|dispersion|angle of deviation)\b|પ્રિઝમ/i.test(q),
    build: buildOpticalPrismSvg,
  },
  {
    matches: (q) =>
      /activation energy|reaction coordinate|catalyst|arrhenius|energy profile|exothermic|endothermic|સક્રિયકરણ/i.test(q),
    build: buildReactionEnergySvg,
  },
  {
    matches: (q) => /galvanic|daniell|electrochemical cell|salt bridge|anode.*cathode|વિદ્યુતરાસાયણિક/i.test(q),
    build: buildGalvanicCellSvg,
  },
  {
    matches: (q) =>
      /(derivative|tangent|secant|differentiation|slope of curve|વિકલન|સ્પર્શક)/i.test(q) &&
      /(diagram|graph|visual|geometric|curve|tangent|explain|meaning|સમજાવો)/i.test(q),
    build: buildDerivativeTangentSvg,
  },
  {
    matches: (q) => /chloroplast|photosynthesis|thylakoid|calvin cycle|stroma|હરિતકણ|પ્રકાશસંશ્લેષણ/i.test(q),
    build: buildChloroplastPhotosynthesisSvg,
  },
  {
    matches: (q) => /neuron|axon|dendrite|synapse|nerve impulse|ચેતાકોષ/i.test(q),
    build: buildNeuronSynapseSvg,
  },
];

const EXPLICIT_DIAGRAM_REQUEST_RE =
  /\b(diagram|figure|draw|sketch|chart|graph|visual|illustration|schematic|cross.?section|anatomy|dissection|circuit|plot|આકૃતિ|ચિત્ર)\b/i;

/**
 * Reports honestly when a user explicitly requests a diagram/visual that neither
 * school PDFs nor the verified conceptual vector registry can depict reliably.
 */
export function assessVisualSupport(input: {
  query: string;
  visualsCount: number;
}): { visualUnavailableReason?: string } {
  if (input.visualsCount > 0) return {};
  if (EXPLICIT_DIAGRAM_REQUEST_RE.test(input.query)) {
    return {
      visualUnavailableReason:
        'No extracted source figure from approved school documents or verified conceptual vector schematic is available for this specific diagram request.',
    };
  }
  return {};
}

/**
 * Selects original conceptual SVG visual(s) across Physics, Chemistry, Mathematics, and Biology
 * cleanly from the declarative registry when school source figures are unavailable or supplementary clarity helps.
 */
export function selectConceptualFallbackVisuals(input: {
  query: string;
  subjectName: string;
}): MessageVisual[] {
  const q = input.query.toLowerCase();
  const specs: ConceptualSvgSpec[] = [];

  for (const entry of CONCEPTUAL_SVG_REGISTRY) {
    if (entry.matches(q, input.subjectName)) {
      specs.push(entry.build());
    }
  }

  // Deduplicate by key and cap cleanly at 3 inline visuals
  const unique: ConceptualSvgSpec[] = [];
  const seen = new Set<string>();
  for (const s of specs) {
    if (!seen.has(s.key)) {
      seen.add(s.key);
      unique.push(s);
    }
    if (unique.length >= 3) break;
  }

  const selectedAt = new Date().toISOString();
  return unique.map((s, idx) => ({
    id: `fig_orig_${idx + 1}`,
    kind: 'original_svg',
    provenanceType: 'ORIGINAL_EXPLANATORY_DIAGRAM',
    assetId: s.key,
    selectedAt,
    title: s.title,
    caption: s.caption,
    svgMarkup: s.svgMarkup,
    attributionLabel: 'Original Conceptual Illustration (Diagram Engine)',
    altText: s.altText,
    placementHint: s.placementHint,
  }));
}
