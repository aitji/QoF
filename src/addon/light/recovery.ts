import { system, world, type Dimension } from "@minecraft/server"
import { debug } from "../../lib"
import { cfg } from "./lib"
import { lightMap, type Entry } from "./state"
import { clsLight, forget } from "./storage"

const {
    ENABLED, LOAD_TIMEOUT, AREA_PREFIX,
    MAX_LOADING_CHUNKS
} = cfg

const loadingChunks = new Map<string, Map<string, Entry>>()
let nextAreaId = 0

export const hasActiveLight = (entry: Entry) => {
    if (!ENABLED) return false
    for (const source of entry.sources.values())
        if (source.level > 0 && source.until >= system.currentTick)
            return true
    return false
}

const removeArea = (id: string) => {
    try {
        const manager = world.tickingAreaManager
        if (manager.hasTickingArea(id)) manager.removeTickingArea(id)
    } catch (e) {
        debug(`§7light ticking area removal: ${e}`)
        system.runTimeout(() => removeArea(id), 20)
    }
}

export const clearRecoveryAreas = () => {
    try {
        for (const { identifier } of world.tickingAreaManager.getAllTickingAreas())
            if (identifier.startsWith(AREA_PREFIX)) removeArea(identifier)
    } catch (e) { debug(`§7light ticking area listing: ${e}`) }
}

export const recoverLightChunk = async (dimension: Dimension, key: string, entry: Entry) => {
    const x = Math.floor(entry.x / 16) * 16
    const z = Math.floor(entry.z / 16) * 16
    const chunk = `${entry.dim}|${x}|${z}`
    const pending = loadingChunks.get(chunk)
    if (pending) {
        pending.set(key, entry)
        return
    }
    if (loadingChunks.size >= MAX_LOADING_CHUNKS) return

    const id = `${AREA_PREFIX}${system.currentTick}_${++nextAreaId}`
    const entries = new Map([[key, entry]])
    const options = { dimension, from: { x, y: entry.y, z }, to: { x: x + 15, y: entry.y, z: z + 15 } }
    let timer: number | undefined
    let loaded = false
    const finish = () => {
        if (loadingChunks.get(chunk) === entries) {
            loadingChunks.delete(chunk)
            if (!loaded) for (const stale of entries.values()) stale.retry = system.currentTick + LOAD_TIMEOUT
            entries.clear()
        }
        removeArea(id)
    }

    try {
        const manager = world.tickingAreaManager
        if (manager.chunkCount >= manager.maxChunkCount || !manager.hasCapacity(options)) return
        loadingChunks.set(chunk, entries)
        timer = system.runTimeout(finish, LOAD_TIMEOUT)
        await manager.createTickingArea(id, options)
        if (loadingChunks.get(chunk) !== entries) return
        loaded = true

        for (const [lightKey, stale] of entries) {
            if (lightMap.get(lightKey) !== stale || hasActiveLight(stale)) continue
            try {
                const block = dimension.getBlock(stale)
                if (!block) continue
                clsLight(block, stale)
                forget(lightKey)
            } catch (e) { debug(`§7frozen light cleanup: ${e}`) }
        }
    } catch (e) {
        if (loadingChunks.get(chunk) === entries) debug(`§7light ticking area: ${e}`)
    } finally {
        if (timer !== undefined) {
            system.clearRun(timer)
            finish()
        }
    }
}
