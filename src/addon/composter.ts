import { deferInteraction } from "../core/interaction"
import {
    type Block, type BlockPistonComponent, type Container, type Dimension,
    type PistonActivateAfterEvent, type Vector3,
    type PlayerInteractWithBlockBeforeEvent,
    type PlayerPlaceBlockAfterEvent,
    BlockTypes, ItemComponentTypes, ItemStack, system, world
} from "@minecraft/server"
import { cache, checkPerm, clamp, createThrottle, getInv, isCreative, playSound, reduceItem, RUNTIME, swing } from "../lib"
const {
    COMPOSTER: {
        ENABLED, WORK_WITH_HOPPER, BLOCK_TYPEID, ITEMS, SOUND_FILL_SUCCESS,
        SOUND_FILL, SOUND_READY, DELAY_BEFORE_READY,
        HOPPER_TYPEID, HOPPER_INTERVAL_TICK, DATA_LOSS_DYP,
        PARTICLE_FILL_SUCCESS, DATA_COMPOSTER_LOCATION, SOUND_FILL_BONEMEAL
    }
} = RUNTIME

const LEVEL = 'composter_fill_level'
const NAMESPACE = 'minecraft:'.length
const throttled = createThrottle(8)
const EQUIPPABLE = new Set(['minecraft:leather_helmet', 'minecraft:leather_chestplate', 'minecraft:leather_leggings', 'minecraft:leather_boots'])

const composterSet = new Set<string>()
const ripeningAt = new Map<string, number>()
const saveSet = () => world.setDynamicProperty(DATA_COMPOSTER_LOCATION, JSON.stringify([...composterSet]))
const lossData = (): Record<string, 1> => {
    try {
        const raw = world.getDynamicProperty(DATA_LOSS_DYP)
        const data = typeof raw === 'string' ? JSON.parse(raw) : {}
        return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
    } catch { return {} }
}
const saveLoss = (data: Record<string, 1>) => world.setDynamicProperty(DATA_LOSS_DYP, JSON.stringify(data))

// helper
const locKey = (dim: Dimension, { x, y, z }: Vector3) => `${dim.id.slice(NAMESPACE)}:${x}:${y}:${z}`
const parseKey = (key: string) => {
    const [dim, x, y, z] = key.split(':')
    return { dimension: cache.getCachedDimension(dim), loc: { x: +x, y: +y, z: +z } }
}
const isStew = (id: string) => id.endsWith('_stew') || id.endsWith('_soup')
const setLevel = (block: Block, level: number) => block.setPermutation(block.permutation.withState(LEVEL, clamp(level)))
const track = (dim: Dimension, block: Block) => {
    const key = locKey(dim, block)
    if (composterSet.has(key)) return

    composterSet.add(key)
    saveSet()
}

const ripen = (dim: Dimension, loc: Vector3) => {
    let block: Block | undefined
    try { block = dim.getBlock(loc) } catch { return false }
    if (!block) return false
    if (block.typeId === BLOCK_TYPEID && block.permutation.getState(LEVEL) === 7) {
        setLevel(block, 8)
        playSound(dim, loc, SOUND_READY)
    }
    return true
}

const ripenLater = (block: Block, dim: Dimension, loc: Vector3) => {
    const key = locKey(dim, block)
    saveLoss({ ...lossData(), [key]: 1 })
    ripeningAt.set(key, system.currentTick + DELAY_BEFORE_READY)

    system.runTimeout(() => {
        if (!ripen(dim, loc)) return
        ripeningAt.delete(key)

        const data = lossData()
        delete data[key]
        saveLoss(data)
    }, DELAY_BEFORE_READY)
}

if (ENABLED) system.run(() => {
    try {
        const raw = world.getDynamicProperty(DATA_COMPOSTER_LOCATION)
        const values = typeof raw === 'string' ? JSON.parse(raw) : []
        if (Array.isArray(values)) for (const key of values) if (typeof key === 'string') composterSet.add(key)
    } catch (error) { console.warn(`[QoF composter tracking] ${error}`) }
})

if (ENABLED) system.runInterval(() => {
    const data = lossData()
    let changed = false
    for (const key of Object.keys(data)) {
        if (system.currentTick < (ripeningAt.get(key) ?? 0)) continue
        try {
            const { dimension, loc } = parseKey(key)
            if (ripen(dimension, loc)) { delete data[key]; ripeningAt.delete(key); changed = true }
        } catch { }
    }
    if (changed) saveLoss(data)
}, 20)

export const composter_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, block, itemStack, isFirstEvent } = data
    if (player.isSneaking || !itemStack || block.typeId !== BLOCK_TYPEID) return
    if (!checkPerm(player)) return
    if (throttled(player.id, isFirstEvent, block)) return

    const itemID = itemStack.typeId
    const chance = ITEMS[itemID]
    if (!chance) return
    if (itemStack.getComponent(ItemComponentTypes.Compostable)?.compostingChance) return

    const level = block.permutation.getState(LEVEL) as number
    if (level >= 7) return
    const cancelVanilla = !!itemStack.getComponent(ItemComponentTypes.Food)
        || !!BlockTypes.get(itemID)
        || itemID === 'minecraft:string'
        || itemID === 'minecraft:egg'
        || itemID.endsWith('_egg')
        || EQUIPPABLE.has(itemID)
    deferInteraction(data, (hand, current) => {
        if (!current) return
        if (!isCreative(player)) {
            const next = current.amount > 1 ? reduceItem(current)
                : isStew(itemID) ? new ItemStack('minecraft:bowl', 1) : undefined
            if (!hand.write(next)) return
        }
        track(block.dimension, block)
        const success = Math.random() <= chance
        const dim = player.dimension
        const loc = block.center()

        playSound(dim, loc, SOUND_FILL_BONEMEAL)
        swing(player, hand.hand)
        if (success) {
            playSound(dim, loc, SOUND_FILL_SUCCESS)
            setLevel(block, level + 1)
            dim.spawnParticle(PARTICLE_FILL_SUCCESS, loc)
            if (level === 6) ripenLater(block, dim, loc)
        } else playSound(dim, loc, SOUND_FILL)

    }, { cancelVanilla })
}

export const composter_playerPlaceBlock = ({ block, dimension }: PlayerPlaceBlockAfterEvent) => (block?.typeId === BLOCK_TYPEID) && track(dimension, block)

const pistonAxes = ['y', 'y', 'z', 'z', 'x', 'x'] as const
const pistonChecks = new Map<BlockPistonComponent, { keys: Set<string>, tick: number }>()

export const composter_pistonActivate = ({ block, dimension, piston }: PistonActivateAfterEvent) => {
    const axis = pistonAxes[block.permutation.getState('facing_direction') as number]
    if (!axis) return

    const check = pistonChecks.get(piston) ?? { keys: new Set<string>(), tick: system.currentTick }
    const { min, max } = dimension.heightRange
    const include = (loc: Vector3, offset: number) => {
        const pos = { ...loc, [axis]: loc[axis] + offset }
        if (pos.y >= min && pos.y < max) check.keys.add(locKey(dimension, pos))
    }
    const capture = (locations: Vector3[]) => {
        for (const loc of locations) {
            include(loc, -1)
            include(loc, 0)
            include(loc, 1)
        }
        check.tick = system.currentTick
        pistonChecks.set(piston, check)

        const keys = [...check.keys]
        if (keys.some(key => composterSet.has(key))) {
            const size = composterSet.size
            for (const key of keys) composterSet.add(key)
            if (composterSet.size !== size) saveSet()
        }
    }

    const attached = piston.getAttachedBlocksLocations()
    if (!attached.length) {
        for (const offset of [-2, -1, 1, 2]) include(block.location, offset)
        system.run(() => {
            if (!piston.isValid) return
            const later = piston.getAttachedBlocksLocations()
            if (later.length) capture(later)
        })
    }
    capture(attached)
}

// null = vanilla
const scanHopper = (container: Container) => {
    let target = -1
    let bowl = -1
    let empty = -1

    for (let i = 0; i < container.size; i++) {
        const item = container.getItem(i)
        if (!item) {
            if (empty === -1) empty = i
            continue
        }

        if (item.getComponent(ItemComponentTypes.Compostable)?.compostingChance) return null

        if (target === -1 && (isStew(item.typeId) || ITEMS[item.typeId])) target = i
        if (bowl === -1 && item.typeId === 'minecraft:bowl' && item.amount < 64) bowl = i
    }

    return target === -1 ? null : { target, bowl, empty }
}

const giveBowl = (container: Container, slot: number) => {
    if (slot === -1) return

    const amount = container.getItem(slot)?.amount ?? 0
    container.setItem(slot, new ItemStack('minecraft:bowl', amount + 1))
}

let trackTick = system.currentTick + HOPPER_INTERVAL_TICK
export const composter_pending = (tick: number) => {
    if (trackTick > tick) return
    trackTick = tick + HOPPER_INTERVAL_TICK

    const scan = new Set(composterSet)
    const moving = new Set<string>()
    for (const [piston, check] of pistonChecks) {
        const inMotion = tick <= check.tick || (piston.isValid && piston.isMoving)
        for (const key of check.keys) {
            scan.add(key)
            if (inMotion) moving.add(key)
        }
        if (!inMotion) pistonChecks.delete(piston)
    }

    let changed = false
    for (const key of scan) {
        const { dimension, loc } = parseKey(key)
        let block: Block | undefined
        try { block = dimension.getBlock(loc) }
        catch { }

        if (block?.isValid && block.typeId !== BLOCK_TYPEID && block.typeId !== 'minecraft:moving_block') {
            if (!moving.has(key) && composterSet.delete(key)) changed = true
            continue
        }

        if (!composterSet.has(key)) {
            composterSet.add(key)
            changed = true
        }
        if (!block?.isValid || block.typeId !== BLOCK_TYPEID || moving.has(key)) continue

        const level = block.permutation.getState(LEVEL) as number
        if (level === 7 && !ripeningAt.has(key)) ripenLater(block, dimension, block.center())
        if (level >= 7) continue

        const hopper = block.above()
        if (!hopper?.isValid || hopper.typeId !== HOPPER_TYPEID) continue
        if (hopper.getRedstonePower()! > 0) continue

        const perm = hopper.permutation
        if (perm.getState('powered_bit') || perm.getState('facing_direction') !== 0) continue

        const container = getInv(hopper)?.container
        const found = container && scanHopper(container)
        if (!found) continue

        const { target, bowl, empty } = found
        const item = container.getItem(target)!
        const itemID = item.typeId
        const success = Math.random() <= ITEMS[itemID]
        const center = block.center()

        if (item.amount > 1) container.setItem(target, reduceItem(item))
        else {
            container.setItem(target, undefined)
            // todo: put bowl on hopper below if have any <-- this idea is dumb because it will broke bone meal compactor
            if (isStew(itemID)) giveBowl(container, bowl !== -1 ? bowl : target)
        }

        playSound(dimension, center, SOUND_FILL_BONEMEAL)
        if (success) {
            playSound(dimension, center, SOUND_FILL_SUCCESS)
            setLevel(block, level + 1)
            if (level === 6) ripenLater(block, dimension, center)
        } else playSound(dimension, center, SOUND_FILL)
    }

    if (changed) saveSet()
}
