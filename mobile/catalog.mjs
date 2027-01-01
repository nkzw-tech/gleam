import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
export const maxBundleBytes = 64 * 1024 * 1024;
export const maxRequestBytes = 4 * 1024 * 1024;
export const validID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const privateHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
/** @param {unknown} value @returns {value is Record<string,any>} */
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
/** @param {string} text */
const hash = (text) => createHash('sha256').update(text).digest('hex');

/** Keep existing primary receipts valid across upgrades and offline retries.
 * @param {string} agent @param {string} sealed */
export function messageReceipt(agent, sealed) {
  return hash(agent === 'primary' ? sealed : agent + ':' + sealed);
}
// Older hosts ignore unknown fields. Use a distinct action so they cannot
// accidentally register a second phone or publish an app as the original owner.
/** @param {string} action @param {string} [agent] */
export function scopedAction(action, agent = 'primary') {
  return agent === 'primary' ? action : 'agent-v1/' + action;
}
/** @param {string} action */
export function hostAction(action) {
  return action.startsWith('agent-v1/') ? action.slice('agent-v1/'.length) : action;
}

export class RequestError extends Error {
  /** @param {string} message */
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** @param {unknown} ok @param {string} message */
function check(ok, message) {
  if (!ok) {
    throw new RequestError(message);
  }
}

/** @param {Buffer} bytes */
export function imageType(bytes) {
  if (bytes?.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'image/png';
  }
  if (bytes?.[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return 'image/jpeg';
  }
  if (bytes?.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  throw new RequestError('Cover must be a PNG, JPEG or WebP image.');
}

/** @param {Record<string,any>} options */
export function validateRelease(
  { cover, files, icon, id, kind, pinned, subtitle, title, upstream },
  external = false,
) {
  check(
    typeof id === 'string' && validID.test(id),
    'Use a lowercase app ID with letters, numbers, hyphens or underscores.',
  );
  check(['native', 'web'].includes(kind), 'Unknown kind.');
  check(
    typeof title === 'string' &&
      title.trim() &&
      title.length <= 120 &&
      typeof subtitle === 'string' &&
      subtitle.length <= 256,
    'Invalid title or subtitle.',
  );
  check(
    typeof icon === 'string' && /^[\w.-]{1,96}$/.test(icon) && typeof pinned === 'boolean',
    'Invalid icon or pin.',
  );
  check(
    !upstream ||
      (kind === 'web' &&
        typeof upstream === 'string' &&
        (external
          ? validID.test(upstream)
          : /^[a-z0-9][a-z0-9-]{0,62}\.localhost$/.test(upstream))),
    external ? 'Invalid Void app alias.' : 'Upstream must be an app.localhost web app.',
  );
  if (external && files === undefined) {
    return;
  }
  const entry = kind === 'native' ? 'index.js' : 'index.html';
  check(
    isObject(files) && files[entry] && (kind === 'web' || Object.keys(files).length === 1),
    'Missing or invalid ' + entry,
  );
  let bytes = 0;
  for (const [path, item] of Object.entries(files)) {
    check(
      path.length < 1024 &&
        // Reject control characters in local filenames.
        // oxlint-disable-next-line no-control-regex
        !/[\\\u0000-\u001f]/.test(path) &&
        !path.split('/').some((part) => !part || part.startsWith('.') || part === 'node_modules') &&
        !/\.(pem|key|sqlite|db|map)$/i.test(path),
      'Invalid asset path: ' + path,
    );
    check(
      typeof item === 'string' && Buffer.from(item, 'base64').toString('base64') === item,
      'Invalid asset encoding.',
    );
    bytes += Buffer.byteLength(item, 'base64');
  }
  check(bytes <= maxBundleBytes, 'Bundle exceeds 64 MiB.');
  if (cover) {
    check(
      typeof cover === 'string' && Buffer.byteLength(cover, 'base64') <= maxRequestBytes,
      'Cover exceeds 4 MiB.',
    );
    imageType(Buffer.from(cover, 'base64'));
  }
}

/** @param {Record<string,any>} row */
function publicItem(row) {
  const { hasCover, icon, id, installation, kind, pinned, revision, subtitle, title, updatedAt } =
    row;
  return {
    cover: !!hasCover,
    icon,
    id,
    installation,
    kind,
    pinned: !!pinned,
    revision,
    subtitle,
    title,
    updatedAt,
  };
}

// Both endpoints reconstruct the same private standalone snapshot. A secondary
// credential can never pick an arbitrary installation, file tree or storage key.
/** @param {Record<string,any>} meta */
export function snapshotManifest({ agent, icon, source, title }) {
  check(
    typeof agent === 'string' &&
      validID.test(agent) &&
      agent !== 'primary' &&
      typeof source?.id === 'string' &&
      /^[a-f0-9]{64}$/.test(source.id) &&
      typeof source.version === 'string' &&
      /^[a-f0-9]{64}$/.test(source.version),
    'Invalid preview source.',
  );
  const args = {
    agent,
    icon,
    id: 'chat-' + source.id.slice(0, 24),
    kind: 'web',
    pinned: false,
    subtitle: '',
    title,
  };
  validateRelease(args, true);
  const manifest = Buffer.from(
    JSON.stringify({ source: { id: source.id, version: source.version } }),
  ).toString('base64');
  const start = '{"files":{"index.html":"';
  const end = '","gleam.json":"' + manifest + '"}}';
  return { args, end, manifest, start };
}

const fields =
  'r.id,r.revision,r.title,r.subtitle,r.kind,r.icon,r.pinned,r.cover IS NOT NULL AS hasCover,r.updatedAt';
export class Catalog {
  /** @param {{close?:()=>void,exec:(sql:string)=>unknown,prepare:(sql:string)=>{all:(...params:any[])=>any[],get:(...params:any[])=>any,run:(...params:any[])=>{changes:number|bigint}},transactionSync?:<T>(fn:()=>T)=>T}} db */
  constructor(db, agent = 'primary') {
    this.agent = agent;
    this.identity = 'owner';
    this.space = 'personal';
    this.db = db;
    if (agent !== 'primary') {
      const row = db.prepare('SELECT identity,space FROM agents WHERE id=?').get(agent);
      if (!row) {
        throw new RequestError('Unknown agent.', 403);
      }
      this.identity = row.identity;
      this.space = row.space;
      return;
    }
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS invitations(id TEXT PRIMARY KEY, expires INTEGER NOT NULL, claim TEXT) STRICT;
      CREATE TABLE IF NOT EXISTS phones(id TEXT PRIMARY KEY, mode TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS releases (
        id TEXT NOT NULL, revision TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT NOT NULL, icon TEXT NOT NULL,
        pinned INTEGER NOT NULL, kind TEXT NOT NULL, updatedAt INTEGER NOT NULL,
        upstream TEXT, cover BLOB, bundle TEXT NOT NULL, PRIMARY KEY(id,revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS active (
        id TEXT PRIMARY KEY,revision TEXT NOT NULL,
        FOREIGN KEY(id,revision) REFERENCES releases(id,revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS archive(id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS directory(id INTEGER PRIMARY KEY, sealed TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS messages(
        receipt TEXT PRIMARY KEY, sealed TEXT NOT NULL, state TEXT CHECK(state IN ('queued','started'))
      ) STRICT;
    `);
    // Old releases keep their original keys. Backfill once, in the same transaction as the version marker.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS gleam_schema(version INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS identities(id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES identities(id),shared INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS members(space TEXT REFERENCES spaces(id),identity TEXT REFERENCES identities(id),PRIMARY KEY(space,identity)) STRICT;
      CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY,identity TEXT NOT NULL REFERENCES identities(id),space TEXT NOT NULL REFERENCES spaces(id),relay TEXT UNIQUE) STRICT;
      CREATE TABLE IF NOT EXISTS invitation_owners(id TEXT PRIMARY KEY REFERENCES invitations(id) ON DELETE CASCADE,agent TEXT NOT NULL REFERENCES agents(id)) STRICT;
      CREATE TABLE IF NOT EXISTS bindings(device TEXT PRIMARY KEY REFERENCES phones(id) ON DELETE CASCADE,agent TEXT NOT NULL REFERENCES agents(id)) STRICT;
      CREATE TABLE IF NOT EXISTS installations(key TEXT PRIMARY KEY,agent TEXT NOT NULL REFERENCES agents(id),slug TEXT NOT NULL,space TEXT NOT NULL REFERENCES spaces(id),application TEXT NOT NULL,UNIQUE(agent,slug)) STRICT;
      CREATE TABLE IF NOT EXISTS message_routes(receipt TEXT PRIMARY KEY REFERENCES messages(receipt),agent TEXT NOT NULL REFERENCES agents(id)) STRICT;
      CREATE TABLE IF NOT EXISTS directories(agent TEXT PRIMARY KEY REFERENCES agents(id),sealed TEXT NOT NULL) STRICT;
    `);
    const version = db.prepare('SELECT MAX(version) AS version FROM gleam_schema').get()?.version;
    check(!version || version === 1, 'Unsupported catalog version.');
    if (!version) {
      this.transaction(() => {
        db.exec(`INSERT OR IGNORE INTO identities VALUES('owner');
        INSERT OR IGNORE INTO spaces VALUES('personal','owner',0);
        INSERT OR IGNORE INTO members VALUES('personal','owner');
        INSERT OR IGNORE INTO agents VALUES('primary','owner','personal',NULL);
        INSERT OR IGNORE INTO bindings SELECT id,'primary' FROM phones;
        INSERT OR IGNORE INTO installations SELECT id,'primary',id,'personal',id FROM active;
        INSERT OR IGNORE INTO message_routes SELECT receipt,'primary' FROM messages;
        INSERT OR IGNORE INTO gleam_schema VALUES(1);`);
      });
    }
  }

  get context() {
    return { agent: this.agent, identity: this.identity, space: this.space, version: 1 };
  }

  /** Only available to the trusted host operator. No phone or relay route.
   * @param {Record<string,any>} args */
  manageScope(args) {
    switch (args.operation) {
      case 'machine': {
        const { id, relay } = args;
        check(
          typeof id === 'string' &&
            validID.test(id) &&
            id !== 'primary' &&
            typeof relay === 'string' &&
            /^[a-f0-9]{64}$/.test(relay),
          'Invalid machine.',
        );
        const row = this.db.prepare('SELECT relay FROM agents WHERE id=?').get(id);
        if (row) {
          check(row.relay === relay, 'This machine name is already registered.');
          return this.forAgent(id).context;
        }
        return this.addAgent(id, 'owner', 'personal', relay).context;
      }
      case 'agent':
        return this.addAgent(args.id, args.identity, args.space, args.relay).context;
      case 'grant':
      case 'revoke':
        this.membership(args.space, args.identity, args.operation === 'grant');
        return { ok: true };
      case 'install':
        return this.install(args.space, args.id, args.recipient, args.slug);
      default:
        throw new RequestError('Unknown scope operation.');
    }
  }

  /** Trusted host operations. A phone never supplies a principal or an agent.
   * @param {string} agent @param {string} identity @param {string} space @param {string} [relay] */
  addAgent(agent, identity, space, relay) {
    check(
      [agent, identity, space].every((id) => typeof id === 'string' && validID.test(id)) &&
        (relay === undefined || /^[a-f0-9]{64}$/.test(relay)),
      'Invalid agent.',
    );
    this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO identities VALUES(?)').run(identity);
      this.db.prepare('INSERT OR IGNORE INTO spaces VALUES(?,?,0)').run(space, identity);
      check(
        this.db
          .prepare('SELECT 1 FROM spaces WHERE id=? AND owner=? AND shared=0')
          .get(space, identity),
        'Invalid private space.',
      );
      this.db.prepare('INSERT OR IGNORE INTO members VALUES(?,?)').run(space, identity);
      this.db
        .prepare('INSERT INTO agents VALUES(?,?,?,?)')
        .run(agent, identity, space, relay ?? null);
    });
    return this.forAgent(agent);
  }

  /** Scoped machine credentials never authorize host administration.
   * @param {string} digest @param {Record<string,any>} args */
  machine(digest, args) {
    const agent = this.db.prepare('SELECT id FROM agents WHERE relay=?').get(digest)?.id;
    if (!agent || agent === 'primary' || agent !== args?.agent) {
      throw new RequestError('Unauthorized.', 401);
    }
    return this.forAgent(agent);
  }

  /** @param {string} digest @param {Record<string,any>} args */
  machineDevice(digest, args) {
    const machine = this.machine(digest, args);
    return args.operation === 'verify' ? machine.context : machine.pairing(args.operation, args);
  }

  /** @param {string} agent */
  forAgent(agent) {
    return agent === this.agent ? this : new Catalog(this.db, agent);
  }

  /** @param {string} device */
  forDevice(device) {
    if (device === 'legacy' || device === 'invite') {
      return this.forAgent('primary');
    }
    const binding = this.db
      .prepare('SELECT agent FROM bindings JOIN phones ON phones.id=device WHERE device=?')
      .get(device);
    if (!binding) {
      throw new RequestError('Unauthorized.', 401);
    }
    return this.forAgent(binding.agent);
  }

  /** @param {string} id */
  key(id) {
    check(typeof id === 'string' && validID.test(id), 'Invalid item.');
    return this.agent === 'primary' ? id : this.agent + '/' + id;
  }

  /** @param {string} id */
  installation(id) {
    const row = this.db
      .prepare(`SELECT i.space,i.application FROM installations i JOIN members m ON m.space=i.space
    WHERE i.key=? AND i.agent=? AND m.identity=?`)
      .get(this.key(id), this.agent, this.identity);
    if (!row) {
      throw new RequestError('Unknown installation.', 404);
    }
    return this.describe(id, row);
  }
  /** @param {string} id @param {{application:string,space:string}} row */
  describe(id, row) {
    return {
      application: hash(row.application),
      dataScope: 'private',
      id: hash(JSON.stringify([this.agent, id])),
      space: row.space,
      version: 1,
    };
  }

  /** @param {string} space @param {string} identity @param {boolean} [enabled] */
  membership(space, identity, enabled = true) {
    check(
      typeof identity === 'string' &&
        validID.test(identity) &&
        this.db.prepare('SELECT 1 FROM identities WHERE id=?').get(identity),
      'Unknown identity.',
    );
    check(typeof space === 'string' && validID.test(space), 'Invalid space.');
    this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO spaces VALUES(?,?,1)').run(space, this.identity);
      check(
        this.db
          .prepare('SELECT 1 FROM spaces WHERE id=? AND owner=? AND shared=1')
          .get(space, this.identity),
        'Invalid shared space.',
      );
      this.db
        .prepare(
          enabled
            ? 'INSERT OR IGNORE INTO members VALUES(?,?)'
            : 'DELETE FROM members WHERE space=? AND identity=?',
        )
        .run(space, identity);
    });
  }

  /** Pin an app snapshot only. Never inherit routes, reviews, upstream access or data.
   * @param {string} space @param {string} id @param {string} recipient @param {string} [slug] */
  install(space, id, recipient, slug = id) {
    const target = this.forAgent(recipient);
    return this.transaction(() => {
      check(
        this.db
          .prepare(
            'SELECT 1 FROM spaces s JOIN members m ON s.id=m.space WHERE s.id=? AND s.owner=? AND s.shared=1 AND m.identity=?',
          )
          .get(space, this.identity, target.identity),
        'Membership required.',
      );
      const source = this.item(id);
      check(
        ['web', 'native'].includes(source.kind) && source.installation.space === this.space,
        'Only private apps can be installed.',
      );
      const key = target.key(slug);
      this.db
        .prepare('INSERT INTO installations VALUES(?,?,?,?,?)')
        .run(key, recipient, slug, space, this.key(id));
      this.db
        .prepare(`INSERT INTO releases(id,revision,title,subtitle,icon,pinned,kind,updatedAt,cover,bundle)
      SELECT ?,revision,title,subtitle,icon,0,kind,updatedAt,cover,bundle FROM releases WHERE id=? AND revision=?`)
        .run(key, this.key(id), source.revision);
      this.db.prepare('INSERT INTO active VALUES(?,?)').run(key, source.revision);
      return publicItem(target.item(slug));
    });
  }

  /** @param {string} action @param {{id?:string,mode?:string}} args */
  pairing(action, { id, mode }) {
    if (!id || !/^[a-f0-9]{64}$/.test(id)) {
      throw new RequestError('Invalid identifier.');
    }
    const now = Date.now();
    this.db.prepare('DELETE FROM invitations WHERE expires<=?').run(now);
    if (action === 'invite') {
      this.transaction(() => {
        this.db.prepare('INSERT INTO invitations VALUES (?,?,NULL)').run(id, now + 120_000);
        this.db.prepare('INSERT INTO invitation_owners VALUES (?,?)').run(id, this.agent);
      });
    } else if (
      (action === 'inspect' || action === 'cancel') &&
      (this.db.prepare('SELECT agent FROM invitation_owners WHERE id=?').get(id)?.agent ??
        'primary') !== this.agent
    ) {
      throw new RequestError('Invitation expired.', 410);
    } else if (action === 'inspect') {
      const row = this.db.prepare('SELECT claim FROM invitations WHERE id=?').get(id);
      if (!row) {
        throw new RequestError('Invitation expired.', 410);
      }
      return row;
    } else if (action === 'cancel') {
      this.db.prepare('DELETE FROM invitations WHERE id=?').run(id);
    } else if (action === 'unpair') {
      this.transaction(() => {
        this.db.prepare('DELETE FROM bindings WHERE device=? AND agent=?').run(id, this.agent);
        this.db
          .prepare(
            'DELETE FROM phones WHERE id=? AND NOT EXISTS(SELECT 1 FROM bindings WHERE device=?)',
          )
          .run(id, id);
      });
    } else if (action === 'register' && (mode === 'read' || mode === 'control')) {
      this.transaction(() => {
        const prior = this.db.prepare('SELECT agent FROM bindings WHERE device=?').get(id);
        check(!prior || prior.agent === this.agent, 'Device already paired.');
        this.db
          .prepare(
            'INSERT INTO phones VALUES (?,?) ON CONFLICT(id) DO UPDATE SET mode=excluded.mode',
          )
          .run(id, mode);
        this.db.prepare('INSERT OR IGNORE INTO bindings VALUES(?,?)').run(id, this.agent);
      });
    } else {
      throw new RequestError('Invalid device operation.');
    }
    return { context: this.context, ok: true };
  }

  /** @param {string} id @param {unknown} claim */
  claim(id, claim) {
    if (
      !/^[a-f0-9]{64}$/.test(id) ||
      typeof claim !== 'string' ||
      !/^[A-Za-z0-9+/]{60,512}={0,2}$/.test(claim) ||
      !this.db
        .prepare('UPDATE invitations SET claim=? WHERE id=? AND expires>? AND claim IS NULL')
        .run(claim, id, Date.now()).changes
    ) {
      throw new RequestError('Invalid or expired invitation.', 410);
    }
    return { ok: true };
  }

  /** @param {string} id @param {string} method @param {string} path */
  authorizeDevice(id, method, path) {
    const row = this.db
      .prepare('SELECT mode FROM phones JOIN bindings ON id=device WHERE id=? AND agent=?')
      .get(id, this.agent);
    if (!row) {
      throw new RequestError('Unauthorized.', 401);
    }
    if (row.mode === 'read' && method !== 'GET' && path !== '/v1/chat') {
      throw new RequestError('Read only.', 403);
    }
    return row.mode;
  }

  close() {
    this.db.close?.();
  }

  /** @template T @param {()=>T} run */
  transaction(run) {
    if (this.db.transactionSync) {
      return this.db.transactionSync(run);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** @param {Record<string,any>} args @param {{bundle:string,cover?:string}|null} assets */
  publish(args, assets = null) {
    check(
      (args.manifestVersion ?? 1) === 1 && (args.dataScope ?? 'private') === 'private',
      'Unsupported app manifest.',
    );
    validateRelease(args, !!assets);
    const { cover, files, icon, id, kind, pinned, subtitle, title, upstream } = args;
    check(!upstream || this.agent === 'primary', 'Secondary agents require an isolated upstream.');
    const bundle = assets ? assets.bundle : JSON.stringify({ files });
    const revision = hash(
      JSON.stringify([
        id,
        title,
        subtitle,
        kind,
        icon,
        pinned,
        upstream,
        assets ? assets.cover : cover,
        assets ? bundle : hash(bundle),
      ]),
    );
    return this.transaction(() => {
      const key = this.key(id);
      this.db
        .prepare('INSERT OR IGNORE INTO installations VALUES(?,?,?,?,?)')
        .run(key, this.agent, id, this.space, key);
      check(this.installation(id).space === this.space, 'Cannot replace a shared installation.');
      this.db
        .prepare(`INSERT OR IGNORE INTO releases
        (id,revision,title,subtitle,icon,pinned,kind,updatedAt,upstream,cover,bundle) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(
          key,
          revision,
          title,
          subtitle,
          icon,
          +pinned,
          kind,
          Date.now(),
          upstream || null,
          assets
            ? assets.cover
              ? Buffer.from(assets.cover)
              : null
            : cover
              ? Buffer.from(cover, 'base64')
              : null,
          bundle,
        );
      this.db.prepare('INSERT OR REPLACE INTO active VALUES (?,?)').run(key, revision);
      return publicItem(this.item(id, revision));
    });
  }

  /** @param {string} id @param {string} revision @param {boolean} archived */
  archive(id, revision, archived) {
    return this.transaction(() => {
      check(this.item(id).revision === revision, 'The item has changed. Refresh and try again.');
      this.db
        .prepare(
          archived ? 'INSERT OR IGNORE INTO archive VALUES(?)' : 'DELETE FROM archive WHERE id=?',
        )
        .run(this.key(id));
      return { archived };
    });
  }

  /** @param {string} id */
  archived(id) {
    return !!this.db.prepare('SELECT 1 FROM archive WHERE id=?').get(this.key(id));
  }

  /** @param {string} [sealed] */
  directory(sealed, device = 'legacy') {
    if (this.agent !== 'primary') {
      if (sealed) {
        this.db.prepare('INSERT OR REPLACE INTO directories VALUES(?,?)').run(this.agent, sealed);
      }
      const value = this.db
        .prepare('SELECT sealed FROM directories WHERE agent=?')
        .get(this.agent)?.sealed;
      return { sealed: value?.startsWith('{') ? (JSON.parse(value)[device] ?? null) : null };
    }
    if (sealed) {
      this.db.prepare('INSERT OR REPLACE INTO directory VALUES(1,?)').run(sealed);
    }
    const row = this.db.prepare('SELECT sealed FROM directory WHERE id=1').get();
    if (row?.sealed.startsWith('{')) {
      return { sealed: JSON.parse(row.sealed)[device] ?? null };
    }
    return { sealed: device === 'legacy' ? (row?.sealed ?? null) : null };
  }

  /** @param {{sealed:string}} options */
  message({ sealed }) {
    check(
      typeof sealed === 'string' &&
        sealed.length >= 40 &&
        sealed.length <= 96 * 1024 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(sealed),
      'Invalid message.',
    );
    const receipt = messageReceipt(this.agent, sealed);
    this.transaction(() => {
      this.db
        .prepare('INSERT OR IGNORE INTO messages(receipt,sealed) VALUES(?,?)')
        .run(receipt, sealed);
      this.db.prepare('INSERT OR IGNORE INTO message_routes VALUES(?,?)').run(receipt, this.agent);
    });
    return { receipt };
  }

  /** @param {string} receipt */
  messageState(receipt) {
    const row = this.db
      .prepare(
        'SELECT state FROM messages JOIN message_routes USING(receipt) WHERE receipt=? AND agent=?',
      )
      .get(receipt, this.agent);
    if (!row) {
      throw new RequestError('Unknown message.', 404);
    }
    return { state: row.state ?? 'received' };
  }

  catalog(archived = false) {
    return {
      items: this.db
        .prepare(`SELECT ${fields},i.slug,i.application,i.space FROM active JOIN releases r USING(id,revision)
      JOIN installations i ON i.key=r.id JOIN members m ON m.space=i.space WHERE i.agent=? AND m.identity=? AND r.kind IN ('native','web') AND r.id ${archived ? 'IN' : 'NOT IN'} (SELECT id FROM archive)
      ORDER BY r.updatedAt DESC,r.rowid DESC`)
        .all(this.agent, this.identity)
        .map((row) => {
          return publicItem({ ...row, id: row.slug, installation: this.describe(row.slug, row) });
        }),
    };
  }

  /** @param {string} id @param {string} [revision] */
  item(id, revision) {
    const installation = this.installation(id);
    const row = revision
      ? this.db
          .prepare(`SELECT ${fields},r.upstream FROM releases r WHERE id=? AND revision=?`)
          .get(this.key(id), revision)
      : this.db
          .prepare(
            `SELECT ${fields},r.upstream FROM active JOIN releases r USING(id,revision) WHERE id=?`,
          )
          .get(this.key(id));
    if (!row) {
      throw new RequestError('Unknown release.', 404);
    }
    return { ...row, id, installation };
  }

  /** @param {{id:string,revision:string}} options */
  bundle({ id, revision }) {
    this.installation(id);
    return this.db
      .prepare('SELECT bundle FROM releases WHERE id=? AND revision=?')
      .get(this.key(id), revision).bundle;
  }
  /** @param {{id:string,revision:string}} options */
  cover({ id, revision }) {
    this.installation(id);
    return Buffer.from(
      this.db
        .prepare('SELECT cover FROM releases WHERE id=? AND revision=?')
        .get(this.key(id), revision).cover,
    );
  }
  /** @param {string} receipt @param {string} state */
  acknowledge(receipt, state) {
    if (
      !this.db
        .prepare('SELECT 1 FROM message_routes WHERE agent=? AND receipt=?')
        .get(this.agent, receipt)
    ) {
      throw new RequestError('Unknown delivery.', 404);
    }
    this.db
      .prepare("UPDATE messages SET state=? WHERE receipt=? AND state IS NOT 'started'")
      .run(state, receipt);
  }

  pending() {
    return this.db
      .prepare(
        "SELECT receipt,sealed,state FROM messages JOIN message_routes USING(receipt) WHERE agent=? AND state IS NOT 'started' ORDER BY messages.rowid",
      )
      .all(this.agent);
  }
}
