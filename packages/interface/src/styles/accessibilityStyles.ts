import * as stylex from '@stylexjs/stylex';

export const accessibilityStyles = stylex.create({
  visuallyHidden: {
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    position: 'absolute',
    whiteSpace: 'nowrap',
    height: 1,
    width: 1,
  },
});
