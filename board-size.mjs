// A board's authored orientation is independent of the viewer's viewport.
// Existing schema-1 boards without an orientation remain landscape.
export function boardDimensions(board = {}) {
  const orientation = board.orientation;
  if (orientation === undefined || orientation === 'landscape') return {width: 1200, height: 675};
  if (orientation === 'portrait') return {width: 675, height: 1200};
  throw Error('invalid orientation');
}
