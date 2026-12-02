import * as stylex from '@stylexjs/stylex';

import {colors} from './colors.stylex';

export default stylex.create({
  panel: {
    padding: {default: 28, '@media (max-width: 600px)': 20},
    borderColor: colors.border,
    borderRadius: 12,
    borderStyle: 'solid',
    borderWidth: 1,
    backgroundColor: colors.surface,
    maxWidth: 880,
  },
  title: {fontSize: 20, fontWeight: 600, letterSpacing: -0.4, marginBottom: 8},
  description: {color: colors.textMuted, fontSize: 14, lineHeight: 1.6},
  hint: {color: colors.textMuted, fontSize: 13, marginTop: 20},
});
