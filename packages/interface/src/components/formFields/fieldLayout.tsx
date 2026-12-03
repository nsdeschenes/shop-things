import {Field} from '@base-ui/react/field';
import * as stylex from '@stylexjs/stylex';
import type {ReactNode} from 'react';

import styles from './fieldStyles';

export default function FieldLayout({
  name,
  meta,
  label,
  disabled,
  style,
  children,
}: {
  name: string;
  meta: {isDirty: boolean; isTouched: boolean; isValid: boolean};
  label: string;
  disabled?: boolean;
  style?: stylex.StyleXStyles;
  children: ReactNode;
}) {
  return (
    <Field.Root
      disabled={disabled}
      name={name}
      dirty={meta.isDirty}
      touched={meta.isTouched}
      invalid={!meta.isValid}
      {...stylex.props(styles.field, style)}
    >
      <Field.Label {...stylex.props(styles.label)}>{label}</Field.Label>
      {children}
    </Field.Root>
  );
}
