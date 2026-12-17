import { system, world, type Block, type Container, type Entity } from "@minecraft/server"
import { debug, getInv, RUNTIME, type Dir } from "../../lib"
const { CHEST_ID, DOUBLE_CHEST_SIZE, ENTITY_TYPE, MAX_REGIONS } = RUNTIME.CARRIED_CHEST

const REGIONS = 'qof:chest.regions'
export const REGION_TAG = 'region '

const HALF = DOUBLE_CHEST_SIZE / 2
const SIDES: Record<Dir, [left: Dir, right: Dir]> = {
    north: ['west', 'east'],
    south: ['east', 'west'],
    east: ['north', 'south'],
    west: ['south', 'north'],
}

type Region = 0 | 1

export const isCopperChest = (typeId: string) => typeId === 'minecraft:copper_chest' || (typeId.startsWith('minecraft:') && typeId.endsWith('_copper_chest'))
const isPairableChest = (typeId: string) => typeId === CHEST_ID || typeId === 'minecraft:trapped_chest' || isCopperChest(typeId)
export const sameChestType = (a: string, b: string) => a === b || (isCopperChest(a) && isCopperChest(b))

const isFaceChest = (block: Block | undefined, facing: string, typeId: string) =>
    !!block && isPairableChest(typeId) &&
    sameChestType(block.typeId, typeId) &&
    block.permutation.getState("minecraft:cardinal_direction") === facing &&
    getInv(block)?.container?.size === DOUBLE_CHEST_SIZE

const flip = (region: Region): Region => region === 0 ? 1 : 0
export const regionKey = (block: Block) => `${block.dimension.id}|${block.x}|${block.y}|${block.z}`
const readRegions = (): Record<string, Region> => {
    const raw = world.getDynamicProperty(REGIONS)
    try {
        const value = typeof raw === 'string' ? JSON.parse(raw) : {}
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    }
    catch { return {} }
}

const writeRegions = (map: Record<string, Region>) => {
    const keys = Object.keys(map)
    keys.slice(0, Math.max(0, keys.length - MAX_REGIONS)).forEach(k => delete map[k])
    world.setDynamicProperty(REGIONS, Object.keys(map).length ? JSON.stringify(map) : undefined)
}

const setRegion = (block: Block, region: Region) => {
    const map = readRegions()
    const key = regionKey(block)
    delete map[key]

    map[key] = region
    writeRegions(map)
}

const takeRegion = (block: Block): Region | undefined => {
    const map = readRegions()
    const key = regionKey(block)
    const reg = map[key]
    if (reg === undefined) return

    delete map[key]
    writeRegions(map)
    return reg
}

const safeMove = (from: Container, fromSlot: number, to: Container, toSlot: number) => {
    if (!from.getItem(fromSlot)) return
    if (to.getItem(toSlot)) throw new Error('Container destination is occupied')
    from.moveItem(fromSlot, toSlot, to)
}

export const recoverInventory = (entity: Entity) => {
    if (!entity.isValid) return
    const container = getInv(entity)?.container
    if (!container) throw new Error('Saved inventory is unavailable')
    for (let i = 0; i < container.size; i++) {
        const item = container.getItem(i)
        if (!item) continue
        const drop = entity.dimension.spawnItem(item, entity.location)
        try { container.setItem(i, undefined) }
        catch (error) { drop.remove(); throw error }
    }
    entity.remove()
}

export const block2inv = (block: Block, heldInv: Entity): Region | undefined => {
    const container = getInv(block)?.container
    if (!container) return
    const heldCont = getInv(heldInv)!.container!

    if (container.size !== DOUBLE_CHEST_SIZE) {
        for (let i = 0; i < container.size; i++)
            if (container.getItem(i))
                safeMove(container, i, heldCont, i)

        // leftover half
        return takeRegion(block)
    }

    const facing = block.permutation.getState("minecraft:cardinal_direction") as Dir
    const sides = SIDES[facing]
    if (!sides) {
        throw new Error('Unknown double-chest facing')
    }

    const left = block[sides[0]]()
    const hasLeft = isFaceChest(left, facing, block.typeId)
    const partner = hasLeft ? left : block[sides[1]]()
    const paired = isFaceChest(partner, facing, block.typeId)
    if (isPairableChest(block.typeId) && !paired) {
        throw new Error('Could not locate the other chest half')
    }

    const our = hasLeft ? 0 : HALF
    const their = hasLeft ? HALF : 0
    const reg: Region = hasLeft ? 0 : 1

    for (let i = our; i < our + HALF; i++)
        if (container.getItem(i))
            safeMove(container, i, heldCont, i - our)

    if (partner && paired) setRegion(partner, flip(reg))

    // partner half surv
    const parked = Array.from(
        { length: HALF },
        (_, i) => their + i
    ).filter(i => container.getItem(i))
    if (parked.length === 0 || !partner) return reg

    const relay = block.dimension.spawnEntity(ENTITY_TYPE as any, block.location)
    const relayCont = getInv(relay)!.container!
    try {
        for (const i of parked) safeMove(container, i, relayCont, i - their)
    } catch (error) {
        recoverInventory(relay)
        throw error
    }

    system.runTimeout(() => {
        try {
            const partnerCont = getInv(partner)?.container
            if (!partnerCont) return

            for (const i of parked) safeMove(relayCont, i - their, partnerCont, i - their)
        } catch (error) { console.warn(`[QoF chest relay] ${error}`) }
        finally {
            try { recoverInventory(relay) }
            catch (error) { console.warn(`[QoF chest recovery retained ${relay.id}] ${error}`) }
        }
    }, 1)

    return reg
}

export const placeInv = (holdingEntity: Entity, block: Block, blockTypeId: string) => {
    if (!sameChestType(block.typeId, blockTypeId)) throw new Error('Container type changed')
    const destination = getInv(block)?.container
    const source = getInv(holdingEntity)?.container
    if (!destination || !source) throw new Error('Container inventory is unavailable')
    let offset = 0
    let size = destination.size
    if (size === DOUBLE_CHEST_SIZE) {
        const facing = block.permutation.getState('minecraft:cardinal_direction') as Dir
        const sides = SIDES[facing]
        if (!sides) throw new Error('Unknown chest facing')
        const left = block[sides[0]]()
        offset = isFaceChest(left, facing, block.typeId) ? 0 : HALF
        size = HALF
    }
    holdingEntity.teleport(block.center(), { dimension: block.dimension })
    for (let i = 0; i < Math.min(size, source.size); i++) {
        if (!destination.getItem(offset + i)) safeMove(source, i, destination, offset + i)
    }
    recoverInventory(holdingEntity)
}
