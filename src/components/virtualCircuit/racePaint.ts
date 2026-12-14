import { Color, Matrix4, type MeshStandardMaterial } from 'three';

export function racePaint(color: string, frame = new Matrix4()): MeshStandardMaterial['onBeforeCompile'] {
  const paint = new Color(color);
  const contrast = new Color(paint.r + paint.g + paint.b > 1.5 ? '#141923' : '#f4f6fa');
  const offset = (paint.r - paint.b) * 0.32;
  return shader => {
    shader.uniforms.carFrame = { value: frame };
    shader.uniforms.stripeColor = { value: contrast };
    shader.uniforms.stripeOffset = { value: offset };
    shader.vertexShader = `uniform mat4 carFrame; varying vec3 panel;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n panel = (carFrame * vec4(position, 1.)).xyz;');
    shader.fragmentShader = `uniform vec3 stripeColor; uniform float stripeOffset; varying vec3 panel;\n${shader.fragmentShader}`.replace(
      '#include <color_fragment>', `#include <color_fragment>
      float band = abs(panel.y - stripeOffset);
      float edgeWidth = max(fwidth(band), 0.001);
      float stripe = 1.0 - smoothstep(0.09 - edgeWidth, 0.09 + edgeWidth, band);
      stripe += 1.0 - smoothstep(0.014 - edgeWidth, 0.014 + edgeWidth, abs(band - 0.14));
      float slash = abs(panel.x + 0.85 * panel.z - 0.06);
      float flank = smoothstep(0.75, 0.90, abs(panel.y)) * (1.0 - smoothstep(0.10, 0.12, slash));
      float mask = max(stripe, flank) * smoothstep(0.14, 0.26, panel.z);
      #ifdef USE_COLOR
        mask *= step(0.8, vColor.r);
      #endif
      diffuseColor.rgb = mix(diffuseColor.rgb, stripeColor, clamp(mask, 0.0, 1.0));`);
  };
}
