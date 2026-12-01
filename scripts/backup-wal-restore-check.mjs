/**
 * A database restore must be visible to connections that were already open.
 * The old rename-based restore leaves proxy/worker SQLite handles on the old
 * inode, so a fresh login creates a Session in the new file while the proxy
 * looks for it in the old one. Test the actual baseline and the in-place fix
 * with the same DELETE-journal database and an open peer, then independently
 * verify WAL restoration, entirely in disposable dirs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(ROOT, 'lib', 'database-backup.ts');
const SAFE_ERROR_LIB = fs.existsSync(path.join(ROOT, 'lib', 'safe-error.ts'))
  ? path.join(ROOT, 'lib', 'safe-error.ts')
  : path.resolve(ROOT, '..', '..', '..', 'lib', 'safe-error.ts');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-restore-connection-'));
const INPLACE = '    await backupSqliteDatabase(stagedPath, DB_PATH);\n    verifySqliteDatabase(DB_PATH);\n';
const OLD_RENAME = '    removeJournalSidecars(DB_PATH);\n    fs.renameSync(stagedPath, DB_PATH);\n';
let checks = 0, failures = 0;
function check(name, pass, detail = '') {
  checks++;
  if (!pass) failures++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
}

const HARNESS = `
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabaseBackup, restoreDatabaseBackup } from './lib.ts';
const dbPath = path.join(process.cwd(), 'prisma', 'dev.db');
fs.mkdirSync(path.dirname(dbPath),{recursive:true});
fs.mkdirSync(path.join(process.cwd(),'backups'),{recursive:true});
const current = new DatabaseSync(dbPath);
current.exec('PRAGMA journal_mode=' + (process.env.RESTORE_JOURNAL_MODE === 'WAL' ? 'WAL' : 'DELETE') + '; CREATE TABLE Marker(v TEXT); INSERT INTO Marker(v) VALUES (\\'V1\\');');
const saved = await createDatabaseBackup('manual');
current.exec("INSERT INTO Marker(v) VALUES ('V2')");
const peer = new DatabaseSync(dbPath,{readOnly:true});
const before = [current.prepare('SELECT v FROM Marker ORDER BY v').all().map(x=>x.v), peer.prepare('SELECT v FROM Marker ORDER BY v').all().map(x=>x.v)];
const inode = fs.statSync(dbPath).ino;
let restoreError = null;
try { await restoreDatabaseBackup(saved.name); } catch(e) { restoreError = e.code || e.message; }
function read(db) { try{return db.prepare('SELECT v FROM Marker ORDER BY v').all().map(x=>x.v)}catch(e){return 'ERROR:'+String(e.code || e.message)}}
const after = [read(current),read(peer)];
const fresh = new DatabaseSync(dbPath,{readOnly:true});
const freshRows = read(fresh), integrity = fresh.prepare('PRAGMA integrity_check').get().integrity_check;
const safety = fs.readdirSync(path.join(process.cwd(),'backups')).find(x=>x.startsWith('pre-restore-') && x.endsWith('.db'));
const safetyDb = safety ? new DatabaseSync(path.join(process.cwd(),'backups',safety),{readOnly:true}) : null;
const safetyRows=safetyDb ? read(safetyDb) : null;
safetyDb?.close();fresh.close();peer.close();current.close();
console.log('RESULT '+JSON.stringify({before,after,freshRows,integrity,safetyRows,inodeSame:inode===fs.statSync(dbPath).ino,restoreError}));
`;
function run(name, source, mode = 'DELETE') {
  const dir = path.join(SCRATCH,name);fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'lib.ts'),source.replace("from '@/lib/safe-error'","from './safe-error.ts'"));
  fs.copyFileSync(SAFE_ERROR_LIB,path.join(dir,'safe-error.ts'));
  fs.writeFileSync(path.join(dir,'test.ts'),HARNESS);
  const output=execFileSync(process.execPath,['--experimental-strip-types','--disable-warning=ExperimentalWarning','test.ts'],{cwd:dir,encoding:'utf8',timeout:120000,env:{...process.env,RESTORE_JOURNAL_MODE:mode}});
  const line=output.split('\n').find(x=>x.startsWith('RESULT '));
  if(!line)throw Error(name+' missing result');return JSON.parse(line.slice(7));
}
const currentSource=fs.readFileSync(LIB,'utf8').replace(/\r\n/g,'\n');
check('源码通过 SQLite backup 原地恢复且验库',currentSource.includes(INPLACE));
const baselineSource=currentSource.replace(INPLACE,OLD_RENAME);
check('对照组恢复了旧 rename 分支',baselineSource.includes(OLD_RENAME) && !baselineSource.includes(INPLACE));
const baseline=run('baseline',baselineSource), modified=run('modified',currentSource), wal=run('modified-wal',currentSource,'WAL');
console.log('OBSERVED '+JSON.stringify({baseline,modified,wal}));
for (const [name,r] of [['BASELINE',baseline],['MODIFIED',modified]]) {
  check(name+'：相同输入 DELETE 模式恢复前含 V1/V2',JSON.stringify(r.before)==='[["V1","V2"],["V1","V2"]]');
  check(name+'：安全快照保留 V1/V2',JSON.stringify(r.safetyRows)==='["V1","V2"]');
}
check('BASELINE：rename 换 inode',!baseline.inodeSame,JSON.stringify(baseline));
check('BASELINE：旧连接不见已恢复的 V1',JSON.stringify(baseline.after)!=='[["V1"],["V1"]]',JSON.stringify(baseline.after));
check('MODIFIED：原地恢复保留 inode',modified.inodeSame);
check('MODIFIED：现有两个连接均读取 V1',JSON.stringify(modified.after)==='[["V1"],["V1"]]',JSON.stringify(modified.after));
check('MODIFIED：新连接读取 V1 / integrity=ok',JSON.stringify(modified.freshRows)==='["V1"]' && modified.integrity==='ok');
check('MODIFIED：恢复未报错',modified.restoreError===null,String(modified.restoreError));
check('MODIFIED：WAL 连接也原地见到 V1',wal.inodeSame && JSON.stringify(wal.after)==='[["V1"],["V1"]]' && wal.integrity==='ok' && wal.restoreError===null,JSON.stringify(wal));
console.log(`\n${checks-failures}/${checks} passed  (scratch: ${SCRATCH})`);
process.exit(failures===0?0:1);
