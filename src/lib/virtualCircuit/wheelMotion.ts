export function wheelTravel(previous: number, current: number, length: number, delta: number) {
  const difference = current - previous;
  const travel = difference - Math.round(difference / length) * length;
  return Math.abs(travel) <= 0.2 + Math.min(delta, 0.1) * 440 ? travel : 0;
}

export function steerAngle(curvature: number, wheelbase: number, lateral: number) {
  return Math.atan2(wheelbase * curvature, 1 - lateral * curvature);
}

export function wheelRoll(travel: number, radius: number, lateral: number, curvature: number, steer: number) {
  return travel * (1 - lateral * curvature) / (radius * Math.cos(steer));
}

export function spokeBlur(radians: number) {
  return Math.min(1, Math.max(0, (Math.abs(radians) - 0.08) / 0.5));
}
