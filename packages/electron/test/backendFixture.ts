import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import type {DraftRequest, DraftResolution} from '@shop-things/contract';

import type {ActionServiceOptions, BackendDialogs} from '../src/actionService.js';
import {ActionService, databaseOperations} from '../src/actionService.js';
import {DraftCoordinator} from '../src/draftCoordinator.js';
import {FileDatabaseSettings} from '../src/settings.js';
import {success} from './success.js';

export {success};

export const migrationsFolder = fileURLToPath(
  new URL('../../db/migrations', import.meta.url)
);

export const values = {
  firstName: 'Anne',
  lastName: 'Smith',
  address: '',
  city: '',
  province: '',
  postalCode: '',
  phone: '',
  email: '',
  stock: 0,
  balance: '12.34',
  previousBalance: '0.00',
  donate: false,
  hasPickup: false,
  comments: '',
};

export function createDatabaseWithCloseObserver(
  onClose: () => void
): typeof databaseOperations.createDatabase {
  return async (...args) => {
    const handle = await databaseOperations.createDatabase(...args);
    return {
      ...handle,
      close() {
        onClose();
        return handle.close();
      },
    };
  };
}

export function simulatedEditor(drafts = new DraftCoordinator()) {
  const editor = {
    frozen: false,
    draft: '',
    selection: null as number | null,
    requests: [] as DraftRequest[],
    resolutions: [] as DraftResolution[],
    respond: true,
  };
  const participant = {
    documentId: 'document-1',
    prepare(request: DraftRequest) {
      editor.frozen = true;
      editor.requests.push(request);
      if (editor.respond) {
        drafts.reply(participant, {
          ...request,
          hasUnsavedDraft: editor.draft !== '',
        });
      }
    },
    resolve(resolution: DraftResolution) {
      editor.resolutions.push(resolution);
      editor.frozen = false;
      if (resolution.outcome === 'committed') {
        editor.draft = '';
        editor.selection = null;
      }
    },
  };
  const unregister = drafts.register(participant);
  return {
    drafts,
    editor,
    participant,
    unregister,
    edit() {
      editor.draft = 'unsaved';
      editor.selection = 1;
      editor.requests = [];
      editor.resolutions = [];
    },
  };
}

export async function fixture(overrides: Partial<ActionServiceOptions> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-backend-'));
  const choices = {
    create: join(directory, 'work.db') as string | null,
    open: null as string | null,
    csv: join(directory, 'customers.csv') as string | null,
    backup: join(directory, 'backup.db') as string | null,
    restoreSource: join(directory, 'backup.db') as string | null,
    restoreDestination: join(directory, 'restored.db') as string | null,
    discard: true,
  };
  const dialogs: BackendDialogs = {
    createDatabase: async () => choices.create,
    openDatabase: async () => choices.open,
    importCsv: async () => choices.csv,
    exportCsv: async () => choices.csv,
    backupDatabase: async () => choices.backup,
    restoreSource: async () => choices.restoreSource,
    restoreDestination: async () => choices.restoreDestination,
    confirmDiscard: async () => choices.discard,
  };
  const settings = new FileDatabaseSettings(join(directory, 'settings.json'));
  const options = {migrationsFolder, settings, dialogs, ...overrides};
  const service = new ActionService(options);
  return {
    directory,
    choices,
    options,
    service,
    settings,
    async prepareReview(session: string) {
      const {importId} = success(await service.handlers['imports.prepare']({session}));
      return success(await service.handlers['imports.review']({session, importId}));
    },
    cleanup: async () => {
      await service.closeUnprotected();
      await rm(directory, {recursive: true, force: true});
    },
  };
}
