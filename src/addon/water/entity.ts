import {
    type Dimension, type EntityRemoveAfterEvent,
    type EntitySpawnAfterEvent, type Vector3,
    EntityComponentTypes, world, system, ItemStack
} from "@minecraft/server"
import { cursor, debug, playSound, tryRemove, roundRobin, RUNTIME } from "../../lib"
const { WATER_CONCRETE: { KEEP_VELOCITY, BATCH_SIZE, PROCESS_DELAY, DONE_PARTICLE, DONE_SOUND, SLOW_BASE, SLOW_MULTIPLIER } } = RUNTIME

const NAMESPACE = 'minecraft:'
const POWDER = '_concrete_powder'

type Powder = { color: string, amount: number, dimension: Dimension, readyAt: number, location: Vector3, velocity: Vector3 }
const queue = new Map<string, Powder>()
let position = 0

const wetDelay = (amount: number) => SLOW_BASE + Math.floor(Math.sqrt(amount - 1) * SLOW_MULTIPLIER)
export const powder_entityRemove = ({ removedEntityId }: EntityRemoveAfterEvent) => queue.delete(removedEntityId)
export const powder_entitySpawn = ({ entity }: EntitySpawnAfterEvent) => {
    if (!entity?.isValid || entity.typeId !== 'minecraft:item') return
    if (entity.dimension.id === 'minecraft:nether') return

    const itemStack = entity.getComponent(EntityComponentTypes.Item)?.itemStack
    if (!itemStack) return

    const { typeId, amount } = itemStack
    if (!typeId.startsWith(NAMESPACE) || !typeId.endsWith(POWDER)) return

    const color = typeId.slice(NAMESPACE.length, -POWDER.length)
    if (!color) return

    debug(`§7spawn: ${color} x${amount}`)
    queue.set(entity.id, {
        color, amount,
        dimension: entity.dimension,
        readyAt: 0,
        location: entity.location,
        velocity: entity.getVelocity(),
    })
}

const process = (id: string, now: number) => {
    const powder = queue.get(id)
    const entity = world.getEntity(id)
    if (!powder || !entity?.isValid) return queue.delete(id)
    const stack = entity.getComponent(EntityComponentTypes.Item)?.itemStack
    if (!stack || stack.typeId !== `${NAMESPACE}${powder.color}${POWDER}`) return queue.delete(id)
    if (!entity.isInWater || entity.dimension.id === 'minecraft:nether') {
        powder.readyAt = 0
        return
    }
    if (!powder.readyAt || powder.amount !== stack.amount) {
        powder.amount = stack.amount
        powder.readyAt = now + wetDelay(stack.amount)
    }
    if (now < powder.readyAt) return
    queue.delete(id)

    system.runTimeout(() => {
        try {
            if (!entity.isValid) return
            if (!entity.isInWater || entity.dimension.id === 'minecraft:nether') return powder_entitySpawn({ entity } as EntitySpawnAfterEvent)

            const current = entity.getComponent(EntityComponentTypes.Item)?.itemStack
            if (!current || current.typeId !== `${NAMESPACE}${powder.color}${POWDER}`) return
            const dimension = entity.dimension
            const location = entity.location
            const velocity = entity.getVelocity()
            const result = new ItemStack(`${NAMESPACE}${powder.color}_concrete`, current.amount)
            result.nameTag = current.nameTag
            result.setLore(current.getRawLore())
            result.keepOnDeath = current.keepOnDeath
            result.lockMode = current.lockMode
            for (const key of current.getDynamicPropertyIds()) result.setDynamicProperty(key, current.getDynamicProperty(key))
            const concrete = dimension.spawnItem(result, location)
            try { entity.remove() }
            catch {
                concrete.remove()
                powder_entitySpawn({ entity } as EntitySpawnAfterEvent)
                return
            }

            if (KEEP_VELOCITY) concrete.applyImpulse(velocity)
            dimension.spawnParticle(DONE_PARTICLE, location)
            playSound(dimension, location, DONE_SOUND)
        } catch (e) { debug(`§7concrete conversion: ${e}`) }
    }, PROCESS_DELAY)
}

export const powder_pending = () => {
    const now = system.currentTick
    const ids = [...queue.keys()]

    for (const id of roundRobin(ids, position, BATCH_SIZE)) {
        try { process(id, now) }
        catch { }
    }
    position = cursor(position, ids.length, BATCH_SIZE)
}
