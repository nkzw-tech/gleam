// Wrap the client once, before registerClientSchema. No app-specific handlers.
// Only wholly client-owned entities participate. Never dispatch arbitrary
// mutations: a normal app mutation may also write to a remote service.
/**
 * @template {{registerClientSchema:Function,store:{dehydrate:()=>{records:Iterable<readonly [string,object]>}},isClientOwnedType:(type:string)=>boolean,mutations:object}} Client
 * @param {Client} client
 * @param {object} target
 * @returns {Client}
 */
export function withGleam(client, target = globalThis) {
  const register = client.registerClientSchema.bind(client);
  const blocked = /password|secret|token|credential|health|privateKey|authorization/i;
  /** @param {string} name */
  const safe = (name) =>
    !blocked.test(name) && !['__proto__', 'constructor', 'prototype'].includes(name);
  const fields = new Map();
  const actions = new Map();
  function read() {
    const records = [];
    for (const [key, row] of client.store.dehydrate().records) {
      const type = key.slice(0, key.indexOf(':'));
      if (!fields.has(type)) {
        continue;
      }
      records.push({
        data: Object.fromEntries(
          Object.entries(row).filter(([name]) => fields.get(type).includes(name)),
        ),
        type,
      });
    }
    return JSON.stringify({ fields: Object.fromEntries(fields), records });
  }
  /** @param {{types:Record<string,{view:{fields:Record<string,unknown>}} >}} schema @param {Function} define */
  client.registerClientSchema = (schema, define) => {
    const registered = register(schema, (/** @type {{mutation:Function}} */ builder) => {
      const mutations = { ...define?.(builder) };
      for (const type of Object.keys(schema.types)) {
        if (!safe(type) || !client.isClientOwnedType(type)) {
          continue;
        }
        const stored = Object.entries(schema.types[type].view.fields)
          .filter(([key, field]) => field === true && safe(key))
          .map(([key]) => key);
        fields.set(type, stored);
        const name = 'gleamEdit' + actions.size;
        if (Object.hasOwn(mutations, name)) {
          throw Error('Reserved mutation name: ' + name);
        }
        actions.set(type, name);
        mutations[name] = builder.mutation(type, {
          /** @param {{input:Record<string,any>,store:Record<string,Function>}} args */
          resolve({ input, store }) {
            const { create, expected, id, values } = input;
            if (
              expected !== read() ||
              !['string', 'number'].includes(typeof id) ||
              !values ||
              Array.isArray(values) ||
              typeof values !== 'object'
            ) {
              throw Error('Invalid or stale change.');
            }
            const existing = store.get(type, id);
            for (const [field, value] of Object.entries(values)) {
              if (
                field === 'id' ||
                !stored.includes(field) ||
                (existing?.[field] != null && typeof existing[field] !== typeof value)
              ) {
                throw Error('Invalid client field.');
              }
            }
            if (create === true) {
              return store.create(type, { ...values, id });
            }
            if (!existing) {
              throw Error('Missing record.');
            }
            return store.update(type, id, values);
          },
        });
      }
      return mutations;
    });
    Object.assign(target, {
      gleamFate: {
        installation: gleamInstallation(target),
        read,
        /** @param {string} expected @param {string} raw */
        async write(expected, raw) {
          const { create, id, type, values } = JSON.parse(raw);
          const name = actions.get(type);
          if (!name) {
            throw Error('Expected a client type.');
          }
          const mutation = /** @type {Record<string, unknown>} */ (client.mutations)[name];
          if (typeof mutation !== 'function') {
            throw Error('Missing client mutation.');
          }
          await mutation({ input: { create, expected, id, values } });
        },
      },
    });
    return registered;
  };
  return client;
}

/** Local persistence hint only. Never authorize a request using JavaScript metadata.
 * @param {object} target */
export function gleamInstallation(target = globalThis) {
  const value =
    /** @type {{gleamInstallation?:{application:string,dataScope:string,id:string,space:string,version:number}}} */ (
      target
    ).gleamInstallation;
  if (!value) {
    return null;
  }
  const { application, dataScope, id, space, version } = value;
  if (
    version !== 1 ||
    dataScope !== 'private' ||
    typeof space !== 'string' ||
    ![id, application].every((key) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))
  ) {
    throw Error('Unsupported Gleam installation.');
  }
  return Object.freeze({ application, dataScope, id, space, version });
}
