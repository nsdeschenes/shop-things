import {Field} from '@base-ui/react/field';
import * as stylex from '@stylexjs/stylex';

import formContexts from '../../forms/formContexts';
import FieldLayout from './fieldLayout';
import styles from './fieldStyles';

export type TextareaFieldProps = {
  disabled?: boolean;
  readOnly?: boolean;
  label: string;
};

export default function TextareaField({label, disabled, readOnly}: TextareaFieldProps) {
  const field = formContexts.useFieldContext<string>();
  return (
    <FieldLayout name={field.name} meta={field.state.meta} label={label}>
      <Field.Control
        render={<textarea />}
        disabled={disabled}
        readOnly={readOnly}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onValueChange={field.handleChange}
        {...stylex.props(styles.textarea)}
      />
    </FieldLayout>
  );
}
