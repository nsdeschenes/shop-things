import type {Client, CreateCustomerInput, DatabaseState} from '@shop-things/contract';

export function customerValues(
  overrides: Partial<CreateCustomerInput>
): CreateCustomerInput {
  return {
    firstName: '',
    lastName: '',
    address: '',
    city: '',
    province: '',
    postalCode: '',
    phone: '',
    email: '',
    stock: 0,
    balance: '0.00',
    previousBalance: '0.00',
    donate: false,
    hasPickup: false,
    comments: '',
    ...overrides,
  };
}

export function installDatabaseEmitter(client: Client) {
  let notify!: (state: DatabaseState) => void;
  client.database.onStateChanged = listener => {
    notify = listener;
    return () => {};
  };

  return (state: DatabaseState) => notify(state);
}
