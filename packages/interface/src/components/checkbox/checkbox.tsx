import {Checkbox as BaseCheckbox} from '@base-ui/react/checkbox';
import {CheckIcon, MinusIcon} from '@heroicons/react/16/solid';
import * as stylex from '@stylexjs/stylex';

import {colors} from '../../styles/colors.stylex';
import {controls} from '../../styles/controls.stylex';
import {radii} from '../../styles/radii.stylex';

const styles = stylex.create({
  root: {
    padding: 0,
    borderColor: colors.checkboxBorder,
    borderRadius: radii.checkbox,
    borderStyle: 'solid',
    borderWidth: controls.borderWidth,
    alignItems: 'center',
    backgroundColor: colors.surface,
    color: colors.primary,
    cursor: 'pointer',
    display: 'inline-flex',
    flexShrink: 0,
    justifyContent: 'center',
    outlineColor: colors.focusRing,
    outlineOffset: controls.buttonFocusOffset,
    height: 18,
    width: 18,
  },
  indicator: {display: 'inline-flex'},
});

export default function Checkbox(
  props: Omit<BaseCheckbox.Root.Props, 'className' | 'style'>
) {
  return (
    <BaseCheckbox.Root {...props} {...stylex.props(styles.root)}>
      <BaseCheckbox.Indicator
        aria-hidden="true"
        {...stylex.props(styles.indicator)}
        render={(indicatorProps, state) => (
          <span {...indicatorProps}>
            {state.indeterminate ? (
              <MinusIcon width={14} height={14} />
            ) : (
              <CheckIcon width={14} height={14} />
            )}
          </span>
        )}
      />
    </BaseCheckbox.Root>
  );
}
