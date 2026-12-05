import type {Customer} from '@shop-things/contract';
import {formOptions} from '@tanstack/react-form';

import customerFormSchema from './customerFormSchema';

const newCustomerFields = {
  firstName: '',
  lastName: '',
  address: '',
  city: '',
  province: 'NS',
  postalCode: '',
  phone: '',
  email: '',
  stock: 0,
  previousBalance: '0.00',
  balance: '0.00',
  donate: false,
  hasPickup: false,
  comments: '',
} satisfies Omit<Customer, 'id' | 'customerNumber'>;

export default function customerFormOptions(customer?: Customer) {
  const schema = customerFormSchema(Boolean(customer));
  const fields = customer ?? newCustomerFields;
  return formOptions({
    validators: {
      onMount: schema,
      onChange: schema,
      onBlur: schema,
      onSubmit: schema,
    },
    defaultValues: {
      customerNumber: customer ? String(customer.customerNumber) : '',
      firstName: fields.firstName,
      lastName: fields.lastName,
      address: fields.address,
      city: fields.city,
      province: fields.province.toUpperCase() || newCustomerFields.province,
      postalCode: fields.postalCode.toUpperCase(),
      phone: fields.phone,
      email: fields.email,
      stock: String(fields.stock),
      previousBalance: fields.previousBalance,
      balance: fields.balance,
      donate: fields.donate,
      hasPickup: fields.hasPickup,
      comments: fields.comments,
    },
  });
}
