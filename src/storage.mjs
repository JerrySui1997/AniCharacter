const KEY = 'current-cast';
let database;
function openDatabase() {
  if (!database) database = new Promise((resolve,reject) => {
    if (!globalThis.indexedDB) return reject(new Error('Local database unavailable.'));
    const request = indexedDB.open('AniCharacterStudio', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}
export async function restoreLocal() {
  try {
    const db = await openDatabase();
    return await new Promise((resolve,reject) => {
      const get = db.transaction('projects').objectStore('projects').get(KEY);
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
  } catch { try { return localStorage.getItem('AniCharacter/current'); } catch { return null; } }
}
export async function saveLocal(project) {
  let db;
  try { db = await openDatabase(); } catch { localStorage.setItem('AniCharacter/current', JSON.stringify(project)); return; }
  await new Promise((resolve,reject) => {
    const tx = db.transaction('projects','readwrite');
    tx.objectStore('projects').put(project,KEY);
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Could not write local project.'));
  });
}

