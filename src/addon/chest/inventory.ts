import { system, world, type Block, type BlockPermutation, type Container, type Entity, type ItemStack } from "@minecraft/server"
import { debug, getInv, RUNTIME, type Dir } from "../../lib"
const { CHEST_ID, DOUBLE_CHEST_SIZE, ENTITY_TYPE, KICK_TICK, MAX_REGIONS, MAX_SETTLE_TICKS } = RUNTIME.CARRIED_CHEST

const REGIONS = 'qof:chest.regions'
export const REGION_TAG = 'region '

const HALF = DOUBLE_CHEST_SIZE / 2
const SIDES: Record<Dir, [left: Dir, right: Dir]> = {
    north: ['west', 'east'],
    south: ['east', 'west'],
    east: ['north', 'south'],
    west: ['south', 'north'],
}

type Snapshot = (ItemStack | undefined)[]
type Region = 0 | 1 // 0=top 0-26, 1=bottom 27-53
type Pair = {
    items: Snapshot
    seen?: Region
    known?: Region
    ruleRegion: Region
}

export const isCopperChest = (typeId: string) => typeId.startsWith('minecraft:') && typeId.endsWith('_copper_chest')
const isPairableChest = (typeId: string) => typeId === CHEST_ID || isCopperChest(typeId)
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
    try { return typeof raw === 'string' ? JSON.parse(raw) : {} }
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

const regionOf = (entity: Entity): Region | undefined => {
    const tag = entity.getTags().find(t => t.startsWith(REGION_TAG))
    if (!tag) return
    return tag.substring(REGION_TAG.length) === '1' ? 1 : 0
}

const copyInv = (container: Container): Snapshot => Array.from({ length: container.size }, (_, i) => container.getItem(i))
const safeMove = (from: Container, fromSlot: number, to: Container, toSlot: number) => {
    try { from.moveItem(fromSlot, toSlot, to) }
    catch { }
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
        heldInv.remove()
        throw debug("§c[chest] unknown double-chest face")
    }

    const left = block[sides[0]]()
    const hasLeft = isFaceChest(left, facing, block.typeId)
    const partner = hasLeft ? left : block[sides[1]]()
    const paired = isFaceChest(partner, facing, block.typeId)
    if (isPairableChest(block.typeId) && !paired) {
        heldInv.remove()
        throw debug("§c[chest] couldn't locate other halve")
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
    for (const i of parked) safeMove(container, i, relayCont, i - their)

    system.runTimeout(() => {
        try {
            const partnerCont = getInv(partner)?.container
            if (!partnerCont) return

            for (const i of parked) safeMove(relayCont, i - their, partnerCont, i - their)
        } finally { relay.remove() }
    }, 1)

    return reg
}

const fillSingle = (heldInv: Entity, block: Block, region?: Region) => {
    const container = getInv(block)?.container
    if (!container) return
    const heldCont = getInv(heldInv)!.container!

    for (let i = 0; i < container.size; i++) safeMove(heldCont, i, container, i)
    heldInv.remove()

    // may get partner
    if (region !== undefined) setRegion(block, region)
}

const readPair = (block: Block): Pair | undefined => {
    const cont = getInv(block)?.container
    if (cont?.size !== DOUBLE_CHEST_SIZE) return

    const facing = block.permutation.getState("minecraft:cardinal_direction") as Dir
    const sides = SIDES[facing]
    if (!sides) return

    const left = block[sides[0]]()
    const hasLeft = isFaceChest(left, facing, block.typeId)
    const partner = hasLeft ? left : block[sides[1]]()
    const ruleReg: Region = hasLeft ? 0 : 1

    const view = copyInv(cont)
    const lo = view.slice(0, HALF)
    const hi = view.slice(HALF)
    const loUsed = lo.some(Boolean)
    const hiUsed = hi.some(Boolean)

    let seen: Region | undefined
    if (loUsed !== hiUsed) seen = loUsed ? 0 : 1
    else if (loUsed) seen = flip(ruleReg)

    const items: Snapshot = seen === 1 ? hi : seen === 0 ? lo : new Array(HALF).fill(undefined)
    const known = partner && isFaceChest(partner, facing, block.typeId) ? takeRegion(partner) : undefined
    return { items, seen, known, ruleRegion: ruleReg }
}

const fillPair = (heldInv: Entity, block: Block, perm: BlockPermutation, mine: Region, partnerItems: Snapshot, waited = 0) => {
    if (!heldInv.isValid) return

    const dest = getInv(block)?.container
    if (dest?.size !== DOUBLE_CHEST_SIZE) {
        if (waited < MAX_SETTLE_TICKS) {
            if (waited === KICK_TICK) {
                try {
                    block.setType("minecraft:air")
                    block.setPermutation(perm)
                } catch (e) { debug(`§7[chest] re-place failed:§8 ${e}`) }
            }

            system.runTimeout(() => fillPair(heldInv, block, perm, mine, partnerItems, waited + 1), 1)
            return
        }

        debug(`§c[chest] pair did not settle, falling back to single fill`)
        if (dest) {
            const heldCont = getInv(heldInv).container!
            for (let i = 0; i < dest.size; i++) safeMove(heldCont, i, dest, i)
        }
        heldInv.remove()
        return
    }

    try {
        const heldCont = getInv(heldInv)!.container!
        const theirs = flip(mine)

        for (let i = 0; i < HALF; i++) {
            dest.setItem(mine * HALF + i, heldCont.getItem(i))
            dest.setItem(theirs * HALF + i, partnerItems[i])
        }
    } finally { heldInv.remove() }
}

export const placeInventory = (holdingEntity: Entity, block: Block, blockTypeId: string) => {
    const { dimension, location } = block
    const perm = block.permutation
    const mine = regionOf(holdingEntity)

    const pairable = isPairableChest(blockTypeId)
    let pair = pairable ? readPair(block) : undefined

    // fresh block
    dimension.setBlockType(location, "minecraft:air")
    const placed = dimension.getBlock(location)!
    placed.setPermutation(perm)

    if (!pair && pairable) pair = readPair(placed)
    if (pair) {
        const partnerRegion = pair.known ?? pair.seen
        const mineRegion = mine ?? (partnerRegion !== undefined ? flip(partnerRegion) : pair.ruleRegion)
        fillPair(holdingEntity, placed, perm, mineRegion, pair.items)
    } else fillSingle(holdingEntity, placed, mine)
}
