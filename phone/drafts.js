// Saves unfinished videos on the phone itself (nothing is uploaded).
const open = () => new Promise((done, no) => {
  const r = indexedDB.open('tiktok-editor', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('drafts', { keyPath: 'id' }); r.result.createObjectStore('files'); };
  r.onsuccess = () => done(r.result); r.onerror = () => no(r.error);
});
async function run(stores, mode, work) {
  const db = await open();
  try {
    return await new Promise((done, no) => {
      const t = db.transaction(stores, mode), out = work(...stores.map(s => t.objectStore(s)));
      t.oncomplete = () => done(out?.result); t.onerror = t.onabort = () => no(t.error || new Error('save'));
    });
  } finally { db.close(); }
}
const mine = id => IDBKeyRange.bound(id + '/', id + '/\uffff');

/** Newest first. */
export const list = async () => (await run(['drafts'], 'readonly', d => d.getAll())).sort((a, b) => b.when - a.when);
export const save = info => run(['drafts'], 'readwrite', d => d.put(info));
/** The videos and pictures only need saving once, the first time. files: { name: File } */
export const saveFiles = (id, files) => run(['files'], 'readwrite', f => { for (const [k, v] of Object.entries(files)) f.put(v, `${id}/${k}`); });
export const file = (id, name) => run(['files'], 'readonly', f => f.get(`${id}/${name}`));
export const remove = id => run(['drafts', 'files'], 'readwrite', (d, f) => { d.delete(id); f.delete(mine(id)); });
