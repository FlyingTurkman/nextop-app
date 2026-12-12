/**
 * Typed, validated commands. A command is defined once (in the Electron layer, usually
 * `electron/commands.ts`) and called with full end-to-end types from:
 * - the renderer:  `createCommandClient<typeof commands>()` (nextop-app/commands/client)
 * - Server Actions / Route Handlers: `createServerCommandClient<typeof commands>()` (nextop-app/server)
 *
 * Input is validated with any Standard Schema library (zod ≥3.24, valibot, arktype, …) before
 * `run` executes. Pure module: no `electron` import at runtime.
 */
import type { BrowserWindow } from "electron"
import type { Capability, WindowRole } from "../main/capabilities.js"


// ── Standard Schema (https://standardschema.dev) — the subset NextOP needs ───────────────────

export interface StandardSchemaV1<Input = unknown, Output = Input> {
    readonly "~standard": {
        readonly version: 1
        readonly vendor: string
        readonly validate: (value: unknown) => StandardResult<Output> | Promise<StandardResult<Output>>
        readonly types?: { readonly input: Input; readonly output: Output } | undefined
    }
}

type StandardIssue = {
    readonly message: string
    readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
}

type StandardResult<Output> =
    | { readonly value: Output; readonly issues?: undefined }
    | { readonly issues: ReadonlyArray<StandardIssue> }

export type InferSchemaInput<S> = S extends StandardSchemaV1<infer I, any> ? I : void
export type InferSchemaOutput<S> = S extends StandardSchemaV1<any, infer O> ? O : void


// ── Commands ─────────────────────────────────────────────────────────────────────────────────

/** Who called the command. `server` = the Next server process (Server Actions, Route Handlers). */
export type CommandCaller = WindowRole | "server"

export type CommandContext<Event = never> = {
    /** Caller kind. */
    caller: CommandCaller
    /**
     * The calling window. From the server: the window whose request is being handled (signed by the
     * main process); null outside a request or when that window is gone.
     */
    window: BrowserWindow | null
    /** Sends a progress/stream event to the caller (`client.cmd.stream(input, onEvent)`). */
    emit: (event: Event) => void
}

export type CommandDefinition<S extends StandardSchemaV1 | undefined, Result, Event> = {
    /** Input schema. Omit for commands without input. */
    input?: S
    /**
     * Extra capability required to call this command (on top of `commands`), e.g. `"notes:write"`.
     * Grant it per window role in `security.capabilities`.
     */
    capability?: Capability
    /** Restrict callers. Default: every caller that has the `commands` capability. */
    callers?: readonly CommandCaller[]
    run: (input: InferSchemaOutput<S>, ctx: CommandContext<Event>) => Result | Promise<Result>
}

declare const commandTypes: unique symbol

export type NextOPCommand<Input = any, Result = any, Event = any> = {
    readonly kind: "nextop-command"
    readonly input?: StandardSchemaV1
    readonly capability?: Capability
    readonly callers?: readonly CommandCaller[]
    readonly run: (input: any, ctx: CommandContext<any>) => unknown
    /** Phantom field carrying the types to clients; never present at runtime. */
    readonly [commandTypes]?: { input: Input; result: Result; event: Event }
}

export type CommandRegistry = Record<string, NextOPCommand>

export type CommandInput<C> = C extends NextOPCommand<infer I, any, any> ? I : never
export type CommandResult<C> = C extends NextOPCommand<any, infer R, any> ? R : never
export type CommandEvent<C> = C extends NextOPCommand<any, any, infer E> ? E : never

/**
 * Defines a typed command. Input/result types are inferred. For progress events, annotate the
 * context: `run: async (input, ctx: CommandContext<number>) => { ctx.emit(50) }`.
 */
export function defineCommand<S extends StandardSchemaV1 | undefined = undefined, Result = unknown, Event = unknown>(
    definition: CommandDefinition<S, Result, Event>
): NextOPCommand<InferSchemaInput<S>, Awaited<Result>, Event> {
    if (typeof definition?.run !== "function") {
        throw new TypeError("NextOP: defineCommand requires a `run` function.")
    }
    return { kind: "nextop-command", ...definition } as NextOPCommand<InferSchemaInput<S>, Awaited<Result>, Event>
}

export class CommandError extends Error {
    constructor(message: string, readonly code: "not-found" | "forbidden" | "invalid-input") {
        super(message)
        this.name = "CommandError"
    }
}

function formatIssues(issues: ReadonlyArray<StandardIssue>): string {
    return issues.map((issue) => {
        const path = issue.path?.map((p) => (typeof p === "object" ? String(p.key) : String(p))).join(".")
        return path ? `${path}: ${issue.message}` : issue.message
    }).join("; ")
}

/** Validates `value` with a Standard Schema; throws CommandError('invalid-input') on failure. */
export async function validateWithSchema<S extends StandardSchemaV1>(schema: S, value: unknown): Promise<InferSchemaOutput<S>> {
    const result = await schema["~standard"].validate(value)
    if (result.issues) {
        throw new CommandError(`NextOP: Invalid input — ${formatIssues(result.issues)}`, "invalid-input")
    }
    return result.value as InferSchemaOutput<S>
}

export type RunCommandOptions = {
    caller: CommandCaller
    window: BrowserWindow | null
    emit: (event: unknown) => void
    /** Capability check for the command's own `capability`. */
    isAllowed: (capability: Capability) => boolean
}

/** Looks up, authorizes, validates and runs a command. Used by the main process. */
export async function runCommand(registry: CommandRegistry, name: unknown, input: unknown, options: RunCommandOptions): Promise<unknown> {
    if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(registry, name)) {
        throw new CommandError(`NextOP: Unknown command "${String(name)}".`, "not-found")
    }
    const command = registry[name]
    if (command.callers && !command.callers.includes(options.caller)) {
        throw new CommandError(`NextOP: Command "${name}" cannot be called from ${options.caller}.`, "forbidden")
    }
    if (command.capability && !options.isAllowed(command.capability)) {
        throw new CommandError(`NextOP: Command "${name}" requires the "${command.capability}" capability.`, "forbidden")
    }
    const value = command.input ? await validateWithSchema(command.input, input) : undefined
    return await command.run(value, { caller: options.caller, window: options.window, emit: options.emit })
}

/** Merges command registries, throwing on duplicate names (e.g. two plugins defining the same command). */
export function mergeCommandRegistries(...registries: Array<CommandRegistry | undefined>): CommandRegistry {
    const merged: CommandRegistry = {}
    for (const registry of registries) {
        if (!registry) continue
        for (const [name, command] of Object.entries(registry)) {
            if (Object.prototype.hasOwnProperty.call(merged, name)) {
                throw new Error(`NextOP: Command "${name}" is defined more than once.`)
            }
            if (command?.kind !== "nextop-command") {
                throw new Error(`NextOP: "${name}" is not a command — wrap it with defineCommand().`)
            }
            merged[name] = command
        }
    }
    return merged
}


// ── Client typing (shared by the renderer and server clients) ───────────────────────────────

type CallArgs<C> = [CommandInput<C>] extends [void] ? [input?: undefined] : [input: CommandInput<C>]
type StreamInput<C> = [CommandInput<C>] extends [void] ? undefined : CommandInput<C>

export type CommandCall<C> = ((...args: CallArgs<C>) => Promise<CommandResult<C>>) & {
    /**
     * Calls the command and receives every `ctx.emit` event until it resolves.
     * Pass `undefined` as input for commands without an input schema.
     */
    stream: (input: StreamInput<C>, onEvent: (event: CommandEvent<C>) => void) => Promise<CommandResult<C>>
}

export type CommandClient<R extends CommandRegistry> = { readonly [K in keyof R]: CommandCall<R[K]> }
