import { Matrix4, Mesh, Object3D, Vector3 } from 'three';
import { CORNERS, type WheelAnchors } from '../carModels/modelRules.ts';

export function fitWheelFaces(scene: Object3D, normalization: Matrix4, anchors: WheelAnchors) {
  const wheels = CORNERS.map(corner => {
    const anchor = anchors[corner];
    return { ...anchor, front: corner.endsWith('F'), sectors: new Float32Array(12), depth: 0 };
  });
  if (wheels.some(wheel => !wheel.verified || wheel.z < 0.22 || wheel.z > 0.52 || Math.abs(wheel.y) < 0.35)) return [];
  const point = new Vector3();
  function scan(node: Object3D, parent: Matrix4) {
    const matrix = new Matrix4().multiplyMatrices(parent, node.matrix);
    if (node instanceof Mesh) {
      const positions = node.geometry.getAttribute('position');
      for (let index = 0; index < positions.count; index++) {
        point.fromBufferAttribute(positions, index).applyMatrix4(matrix);
        for (const wheel of wheels) {
          const along = point.x - wheel.x;
          if (Math.abs(along) > wheel.z) continue;
          const height = point.z - wheel.z;
          const depth = (point.y - wheel.y) * Math.sign(wheel.y);
          if (depth < 0.055 || depth > 0.27) continue;
          const radius = Math.hypot(along, height) / wheel.z;
          if (radius > 0.95) continue;
          if (radius < 0.73) wheel.depth = Math.max(wheel.depth, depth);
          if (radius < 0.6) continue;
          const sector = Math.floor((Math.atan2(height, along) / Math.PI + 1) * 6) % 12;
          wheel.sectors[sector] = Math.max(wheel.sectors[sector], depth);
        }
      }
    }
    for (const child of node.children) scan(child, matrix);
  }
  scan(scene, normalization);
  return wheels.flatMap(({ x, y, z, sectors, depth, front }) => {
    const outer = Math.max(...sectors);
    if (outer - Math.min(...sectors) > 0.035 || outer < 0.075 || depth > outer + 0.018) return [];
    return [{ x, y, front, radius: z, face: Math.max(outer, depth) + 0.003 }];
  });
}
