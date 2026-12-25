import {createFormHook} from '@tanstack/react-form';

import CheckboxField from '../components/formFields/checkboxField';
import ProvinceField from '../components/formFields/provinceField';
import TextareaField from '../components/formFields/textareaField';
import TextField from '../components/formFields/textField';
import formContexts from './formContexts';

const {useAppForm} = createFormHook({
  fieldContext: formContexts.fieldContext,
  formContext: formContexts.formContext,
  fieldComponents: {TextField, ProvinceField, CheckboxField, TextareaField},
  formComponents: {},
});

export default useAppForm;
