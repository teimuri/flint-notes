/** A struck flint: grey stone, orange spark. The same shapes are in public/icons/icon.svg. */
const SHAPES = [
  ['M3 32 8 20 20 14.5 31 21.5 38 34 29 43.5 11 43Z', '#8f9199'],
  ['M8 20 20 14.5 31 21.5 18 27Z', '#c9cbd1'],
  ['M8 20 18 27 14 37 3 32Z', '#a9abb3'],
  ['M31 21.5 38 34 27 35 18 27Z', '#7b7d86'],
  ['M14 37 27 35 29 43.5 11 43Z', '#5c5e67'],
  ['M27 35 38 34 29 43.5Z', '#4c4e56'],
  ['M3 32 14 37 11 43Z', '#74767f'],
  ['M36 2.5 38.3 9.7 45.5 12 38.3 14.3 36 21.5 33.7 14.3 26.5 12 33.7 9.7Z', '#ff8a3d'],
] as const;
export function Logo({ size = 24 }: { size?: number }) {
  return <svg className="logo" width={size} height={size} viewBox="0 0 48 48" aria-hidden>{SHAPES.map(([d, fill]) => <path key={d} d={d} fill={fill} />)}</svg>;
}
