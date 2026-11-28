import {fail} from './http.mjs';
import {transaction} from './db.mjs';

export function createArchive(db) {
  function list() {
    return db.prepare(`SELECT u.id, u.name,
        (SELECT count(*) FROM jobs j WHERE j.uid=u.id) AS jobs,
        (SELECT count(*) FROM job_files f JOIN jobs j ON j.id=f.job WHERE j.uid=u.id) AS files
      FROM users u WHERE u.role='archived' ORDER BY u.name`).all();
  }

  function archived(id) {
    const user = db.prepare("SELECT id FROM users WHERE id=? AND role='archived'").get(id);
    if (!user) throw fail(404, 'Not found');
    return user;
  }

  function importJobs(ownerId, id) {
    archived(id);
    return transaction(db, () => {
      const moved = db.prepare('UPDATE jobs SET uid=? WHERE uid=?').run(ownerId, id).changes;
      db.prepare('DELETE FROM sessions WHERE uid=?').run(id);
      db.prepare('DELETE FROM users WHERE id=?').run(id);
      return moved;
    });
  }

  function remove(id) {
    archived(id);
    if (db.prepare("SELECT 1 FROM job_files f JOIN jobs j ON j.id=f.job WHERE j.uid=? AND f.state='running'").get(id)) {
      throw fail(409, 'A file of this account is being translated');
    }
    return transaction(db, () => {
      const removed = db.prepare('DELETE FROM jobs WHERE uid=?').run(id).changes;
      db.prepare('DELETE FROM sessions WHERE uid=?').run(id);
      db.prepare('DELETE FROM users WHERE id=?').run(id);
      return removed;
    });
  }

  return {list, importJobs, remove};
}
