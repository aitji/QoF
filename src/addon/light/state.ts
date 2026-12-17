import { type Block, type Entity, world } from "@minecraft/server"
import { RUNTIME } from "../../lib"
import { LightJournal, type LightRecord } from "./journal"

export const SEP = '|'
export const SUPP_BREAK = 8
export type Kind = 'qof' | 'vanilla' | 'skip'
export type Pos = { dim: string, x: number, y: number, z: number }
export type Source = { level: number, until: number }
export type Entry = Pos & {
    level: number, isWater: boolean, kind: Exclude<Kind, 'skip'>, scan: number,
    placedLevel?: number, sources: Map<string, Source>, retry: number
}

export const lightMap = new Map<string, Entry>()
export const frameSet = new Set<string>()
export const entityLights = new Map<string, Set<string>>()
export const extinguishedSources = new Set<string>()
export const suppressedLocs = new Map<string, number>()
export const suppressUntil = (key: string, until: number) =>
    suppressedLocs.set(key, Math.max(until, suppressedLocs.get(key) ?? 0))
export const legacyKeys = new Map<string, Set<string>>()
export const journal = new LightJournal((id, value) => world.setDynamicProperty(id, value))
export type Write = {
    block: Block, entry: Entry, kind: Entry['kind'], level: number,
    beforeType: string, beforeLevel: number, beforeWater: boolean, initial: boolean
}
export const writes = new Map<string, Write>()
export const lifecycle = { restoring: true, playerCount: 0 }
export const queue = new Map<string, Entity>()

export const bKey = (dim: string, x: number | string, y: number | string, z: number | string) => `${dim}${SEP}${x}${SEP}${y}${SEP}${z}`
export const blockKey = (b: Block) => bKey(b.dimension.id, b.x, b.y, b.z)
export const parseKey = (key: string): Pos => {
    const [dim, x, y, z] = key.split(SEP)
    return { dim, x: +x, y: +y, z: +z }
}

export const frameDypId = (key: string) => `frame${SEP}${key}`
export const record = (entry: Entry): LightRecord | undefined => entry.placedLevel === undefined
    ? undefined
    : { kind: entry.kind, placedLevel: entry.placedLevel, isWater: entry.isWater }
export const untrackOwner = (owner: string, key: string) => {
    const keys = entityLights.get(owner)
    keys?.delete(key)
    if (keys?.size === 0) entityLights.delete(owner)
}
export const trackOwner = (owner: string, key: string) => {
    let keys = entityLights.get(owner)
    if (!keys) entityLights.set(owner, keys = new Set())
    keys.add(key)
}
export const light_removeSource = (owner: string) => {
    extinguishedSources.delete(owner)
    for (const key of entityLights.get(owner) ?? []) lightMap.get(key)?.sources.delete(owner)
    entityLights.delete(owner)
    queue.delete(owner)
}

const { LIGHT: { DECAY_LIGHT_TICK, LIGHT_QUERY_BATCH, LIGHT_PLAYER_BATCH } } = RUNTIME
export const sourceLease = () => (DECAY_LIGHT_TICK + 2 +
    Math.ceil(lifecycle.playerCount / LIGHT_QUERY_BATCH) + Math.ceil(queue.size / LIGHT_PLAYER_BATCH)) * Math.max(1, RUNTIME.INTERVAL_DELAY)
