import { system, type Vector3 } from "@minecraft/server"
import { RUNTIME } from "../_store"
const { BLOCK_INTERACTION_DELAY } = RUNTIME
type Cooldown = { until: number, location?: Vector3 }
const cooldowns: Map<string, Cooldown>[] = []

// caller
export const throttle_playerLeave = (id: string) => {
    for (const until of cooldowns) until.delete(id)
}

// other modules
export const createThrottle = (ticks: number = BLOCK_INTERACTION_DELAY) => {
    const until = new Map<string, Cooldown>()
    cooldowns.push(until)

    return (playerId: string, isFirstEvent = false, location?: Vector3): boolean => {
        const now = system.currentTick
        const prev = until.get(playerId)
        const same =
            prev?.location?.x === location?.x &&
            prev?.location?.y === location?.y &&
            prev?.location?.z === location?.z
        if (!isFirstEvent && same && prev && prev.until > now) return true

        until.set(playerId, { until: now + ticks, location: location && { x: location.x, y: location.y, z: location.z } })
        return false
    }
}
