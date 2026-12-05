// The values cc-modpack keeps in $.state. claude plugin validate checks each
// $.state call's key against this file, which plugin.json names as "types".

/** One name Secret masking gave a secret: the name, the HMAC tag of the value, and the label of the detector that found it. Never the value. */
export type CcModpackSecretName = { readonly name: string; readonly tag: string; readonly label: string }

/** Secret masking's names for one conversation, kept with its transcript, so a secret read again after a resume gets the same name. */
export type CcModpackSecretNames = { readonly version: 1; readonly names: readonly CcModpackSecretName[] }

declare module 'claude-code' {
  interface PluginState {
    'cc-modpack': { 'secret-names': CcModpackSecretNames }
  }
}
