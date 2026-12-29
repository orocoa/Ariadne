import assert from 'node:assert/strict';
import vm from 'node:vm';
import { extractPageFunction } from './page-source.mjs';

export async function assertOriginalArchiveOrder() {
  let finishPreparation;
  const prepared = new Promise(resolve => { finishPreparation = resolve; }), archived = [], nodes = new Map();
  const context = {
    prepareCurrentJobPaste: () => prepared, jobProcessingInProgress: false,
    selectedJobSources: [{ source_document_id: 'synthetic-current-paste' }], LocalJob: {},
    byId: id => {
      if (!nodes.has(id)) nodes.set(id, { value: id === 'job-source-name' ? '合成职位' : '', textContent: '', classList: { add() {}, remove() {} } });
      return nodes.get(id);
    },
    refreshJobImportGate() {}, renderSavedJobSources: async () => {}, beginJobImportLifecycle() {}, ModelImportLifecycle: { STATES: {} },
    archiveSelectedSources: async options => { archived.push(options); return { documents: options.sources, archive: { source_document_id: 'synthetic-archive' } }; },
  };
  vm.createContext(context); vm.runInContext(extractPageFunction('runJobProcessing'), context);
  const pending = context.runJobProcessing();
  assert.equal(archived.length, 0, 'archive waits for pending paste preparation');
  finishPreparation(); await pending;
  assert.equal(archived.length, 1);
  assert.equal(archived[0].sources[0].source_document_id, 'synthetic-current-paste');
  assert.equal(archived[0].adapter, context.LocalJob);
  assert.equal(context.selectedJobArchiveId, 'synthetic-archive');
  context.prepareCurrentJobPaste = async () => { throw Error('synthetic paste preparation failed'); };
  await assert.rejects(context.runJobProcessing(), /synthetic paste preparation failed/);
  assert.equal(archived.length, 1, 'failed preparation never archives an obsolete paste');
}
