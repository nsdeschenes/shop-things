import {Field} from '@base-ui/react/field';
import * as stylex from '@stylexjs/stylex';
import type {ComponentProps} from 'react';

import formContexts from '../../forms/formContexts';
import Input from '../input/input';
import FieldLayout from './fieldLayout';
import styles from './fieldStyles';

export type TextFieldProps = {
  label: string;
  inputMode?: ComponentProps<typeof Input>['inputMode'];
  uppercase?: boolean;
  readOnly?: boolean;
  style?: stylex.StyleXStyles;
};

export default function TextField({
  label,
  inputMode,
  uppercase,
  style,
  readOnly,
}: TextFieldProps) {
  const field = formContexts.useFieldContext<string>();
  return (
    <FieldLayout name={field.name} meta={field.state.meta} label={label} style={style}>
      <Input
        readOnly={readOnly}
        name={field.name}
        inputMode={inputMode}
        value={field.state.value}
        onBlur={field.handleBlur}
        onValueChange={value =>
          field.handleChange(uppercase ? value.toUpperCase() : value)
        }
      />
      {field.state.meta.errors.length > 0 && (
        <Field.Error match {...stylex.props(styles.error)}>
          {[...new Set(field.state.meta.errors.map(error => error?.message))].join(' ')}
        </Field.Error>
      )}
    </FieldLayout>
  );
}
