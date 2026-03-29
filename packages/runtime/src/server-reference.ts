import { callServer } from "./actions-client";

interface ServerReferenceMeta {
  id: string;
  bound: unknown[];
}

const knownServerReferences = new WeakMap<Function, ServerReferenceMeta>();

function createFormActionPayload(reference: Function): {
  action: string;
  name: string;
  method: "POST";
  encType: "multipart/form-data";
  data: FormData | null;
} {
  const meta = knownServerReferences.get(reference);
  if (!meta) {
    throw new Error("Unknown server action reference.");
  }

  const data = new FormData();
  if (meta.bound.length > 0) {
    data.set("_bound", JSON.stringify(meta.bound));
  }

  return {
    action: "/_reora/actions",
    name: `$ACTION_ID_${encodeURIComponent(meta.id)}`,
    method: "POST",
    encType: "multipart/form-data",
    data: [...data.keys()].length > 0 ? data : null,
  };
}

function isSignatureEqual(this: Function, actionId: string, numberOfBoundArgs: number): boolean {
  const meta = knownServerReferences.get(this);
  return Boolean(meta && meta.id === actionId && meta.bound.length === numberOfBoundArgs);
}

function bindServerReference(this: Function, _thisArg: unknown, ...boundArgs: unknown[]): Function {
  const meta = knownServerReferences.get(this);
  if (!meta) {
    return Function.prototype.bind.call(this, _thisArg, ...boundArgs);
  }
  return createServerReference(meta.id, [...meta.bound, ...boundArgs]);
}

function registerServerReference(reference: Function, id: string, bound: unknown[]): void {
  if (knownServerReferences.has(reference)) {
    return;
  }

  knownServerReferences.set(reference, { id, bound });
  Object.defineProperties(reference, {
    $$FORM_ACTION: {
      value(this: Function) {
        return createFormActionPayload(this);
      },
    },
    $$IS_SIGNATURE_EQUAL: {
      value: isSignatureEqual,
    },
    bind: {
      value: bindServerReference,
    },
  });
}

export function createServerReference(actionId: string, boundArgs: unknown[] = []): (...args: unknown[]) => Promise<unknown> {
  const action = (...args: unknown[]) => {
    return callServer(actionId, [...boundArgs, ...args]);
  };
  registerServerReference(action, actionId, boundArgs);
  return action;
}
