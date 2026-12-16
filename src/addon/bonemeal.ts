import { claimInteraction, deferInteraction, interactionKey } from "../core/interaction"
import {
    type Block, type Player,
    type PlayerInteractWithBlockBeforeEvent, type PlayerInteractWithBlockAfterEvent,
    BlockPermutation, system
} from "@minecraft/server"
import { checkPerm, createThrottle, isSolid, reduceItem, swing, isCreative, playSound, checkRandom, isAirOrLight, debug } from "../lib"

type GrowthPlan = () => void
type Grower = (block: Block, player: Player) => GrowthPlan | undefined

const throttled = createThrottle(4)
type NativeGrowth = { typeId: string, targets: Block[] }
const nativeGrowth = new Map<string, Map<string, NativeGrowth>>()
export const bonemeal_playerLeave = (id: string) => nativeGrowth.delete(id)
export const bonemeal_playerInteractWithBlockAfter = (event: PlayerInteractWithBlockAfterEvent) => {
    const pending = nativeGrowth.get(event.player.id)
    const key = interactionKey(event)
    const growth = pending?.get(key)
    if (!pending || !growth) return
    pending.delete(key)
    if (!pending.size) nativeGrowth.delete(event.player.id)
    if (!checkPerm(event.player) || event.block.typeId !== growth.typeId) return
    for (const target of growth.targets) {
        if (!target.isValid || target.typeId !== growth.typeId) break
        puff(target, false, false)
    }
}

const trackSugarCane = (event: PlayerInteractWithBlockBeforeEvent) => {
    const { block, player } = event
    let top = block
    while (top.above()?.typeId === block.typeId) top = top.above()!
    let height = 1
    for (let b = top.below(); b?.typeId === block.typeId; b = b.below()) height++
    const targets: Block[] = []
    for (let i = 1; i <= 3 - height; i++) {
        const target = top.above(i)
        if (!target?.isAir) break
        targets.push(target)
    }
    if (!targets.length || !claimInteraction(event)) return
    const key = interactionKey(event)
    const pending = nativeGrowth.get(player.id) ?? new Map<string, NativeGrowth>()
    const growth = { typeId: block.typeId, targets }
    pending.set(key, growth)
    nativeGrowth.set(player.id, pending)
    system.runTimeout(() => {
        if (pending.get(key) === growth) pending.delete(key)
        if (nativeGrowth.get(player.id) === pending && !pending.size) nativeGrowth.delete(player.id)
    }, 1)
}

export const bonemeal_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, block, itemStack, isFirstEvent } = data
    if (itemStack?.typeId !== 'minecraft:bone_meal') return
    if (!checkPerm(player)) return
    if (throttled(player.id, isFirstEvent, block)) return
    if (block.typeId === 'minecraft:reeds') return trackSugarCane(data)

    const grow = GROWERS[block.typeId]
    if (!grow) return
    if (block.typeId.endsWith('_stem') &&
        (block.permutation.getState('growth') !== 7 || block.permutation.getState('facing_direction') !== 0)) return
    if (block.typeId === 'minecraft:nether_wart' && (block.permutation.getState('age') as number) >= 3) return
    deferInteraction(data, (hand, current) => {
        if (!current) return
        const apply = grow(block, player)
        if (!apply) return
        if (!isCreative(player) && !hand.write(reduceItem(current))) return
        apply()
        swing(player, hand.hand)
    }, { cancelVanilla: false })
}

// helpers
const puff = (at: Block, small = false, sound = true) => {
    const center = at.center()
    const { dimension } = at

    try {
        dimension.spawnParticle(
            small ? 'minecraft:crop_growth_emitter' : 'qof:crop_growth_emitter',
            center
        )

        if (sound) playSound(dimension, center, {
            ID: 'item.bone_meal.use',
            PITCH: checkRandom([0.9, 1.1])
        })
    } catch { }
}

// cactus
const CACTUS_FLOWER = { SMALL: .10, FULL: .25 }
const isOK = (b?: Block): boolean =>
    !!b && b.isAir &&
    [b.north(), b.south(), b.east(), b.west()].every(n => !n || isAirOrLight(n) || !isSolid(n))

const isFlowerOK = (b?: Block): boolean =>
    !!b && b.isAir &&
    [b.north(), b.south(), b.east(), b.west()].every(n => !n || isAirOrLight(n))

const cactus: Grower = (block, player) => {
    let top = block
    while (top.above()?.typeId === 'minecraft:cactus') top = top.above()!

    let height = 1
    let base = top
    for (let b = top.below(); b?.typeId === 'minecraft:cactus'; b = b.below()) {
        height++
        base = b
    }

    const segments: Block[] = []
    while (height + segments.length < 3) {
        const next = top.above(segments.length + 1)
        if (!next || !isOK(next)) break
        segments.push(next)
    }
    const flower = top.above(segments.length + 1)
    const canFlower = isFlowerOK(flower)
    if (!segments.length && !canFlower) return

    return () => {
        puff(block)
        if (segments.length && base.y !== block.y) puff(base, false, false)
        for (const segment of segments) {
            if (!isOK(segment)) return
            segment.setType('minecraft:cactus')
            puff(segment, false, false)
        }
        if (!flower || !canFlower || !isFlowerOK(flower)) return
        const chance = height >= 3 ? CACTUS_FLOWER.FULL : CACTUS_FLOWER.SMALL
        if ((height >= 3 && isCreative(player)) || Math.random() < chance) {
            flower.setType('minecraft:cactus_flower')
            puff(flower, false, false)
        }
    }
}

// nether wart
const netherWart: Grower = (block, player) => {
    const age = block.permutation.getState('age') as number
    if (age >= 3) return undefined
    return () => {
        try {
            const ran = isCreative(player) ? 5 : randInt(2, 5)
            const next = Math.min(3, age + ran)
            block.setPermutation(block.permutation.withState('age', next))
            puff(block, true)
        } catch { }
    }
}

// extend downward (vine)
const hanging: Grower = (block) => {
    const id = block.typeId
    let bottom = block
    for (let i = 0; i < 32; i++) { // cap 32
        const next = bottom.below()
        if (next?.typeId !== id) break
        bottom = next
    }
    const target = bottom.below()
    if (!target?.isAir) return undefined

    return () => {
        try {
            if (!target.isAir) return undefined
            target.setPermutation(bottom.permutation)
            puff(target, true)
        } catch { }
    }
}

// stem
const SIDE: Record<number, (b: Block) => Block | undefined> = {
    2: b => b.north(),
    3: b => b.south(),
    4: b => b.west(),
    5: b => b.east()
}

const isFruitSoil = (b?: Block): boolean =>
    !!b && (b.hasTag('dirt') || b.typeId === 'minecraft:farmland' || b.typeId === 'minecraft:grass_path')

const stem = (fruit: string, chance = 0.5): Grower => (block, player) => {
    const perm = block.permutation
    if (perm.getState('growth') !== 7) return undefined
    if (perm.getState('facing_direction') !== 0) return undefined

    const candidates = Object.entries(SIDE).flatMap(([facing, side]) => {
        const target = side(block)
        return target?.isAir && isFruitSoil(target.below()) ? [{ facing: Number(facing), target }] : []
    })
    if (!candidates.length) return undefined

    return () => {
        const gm = isCreative(player)
        if (!gm && Math.random() >= chance) return puff(block, true)
        const { facing, target } = candidates[Math.floor(Math.random() * candidates.length)]!
        try {
            target.setType(fruit)
            block.setPermutation(block.permutation.withState('facing_direction', facing))
            puff(target)
        } catch { }
    }
}

// chorus
const CHORUS = {
    SURVIVAL_CYCLES: { MIN: 2, MAX: 4 },
    CREATIVE_MAX_STEPS: 1000,
    CREATIVE_FX_EVERY: 4
}

type Plan = () => Block[]
const HORIZONTAL: Array<(b: Block) => Block | undefined> = [b => b.north(), b => b.east(), b => b.south(), b => b.west()]
const OPPOSITE = [2, 3, 0, 1]

const neighboursEmpty = (b: Block, skip = -1): boolean =>
    HORIZONTAL.every((side, i) => i === skip || !!side(b)?.isAir)

const setFlower = (b: Block, age: number) =>
    b.setPermutation(BlockPermutation.resolve('minecraft:chorus_flower', { age }))

const randInt = (min: number, max: number) =>
    min + Math.floor(Math.random() * (max - min + 1))

const canGrow = (f: Block): boolean => {
    try {
        return f.typeId === 'minecraft:chorus_flower' &&
            (f.permutation.getState('age') as number) < 5 &&
            !!f.above()?.isAir
    } catch { return false }
}

const chorusPlan = (flower: Block): Plan | undefined => {
    if (!canGrow(flower)) return

    const age = flower.permutation.getState('age') as number
    const above = flower.above()!

    const below = flower.below()
    let up = false
    let stoneBase = false

    if (below?.typeId === 'minecraft:end_stone') up = true
    else if (below?.typeId === 'minecraft:chorus_plant') {
        let j = 1
        for (let k = 0; k < 4; k++) {
            const s = flower.below(j + 1)
            if (s?.typeId === 'minecraft:chorus_plant') j++
            else {
                if (s?.typeId === 'minecraft:end_stone') stoneBase = true
                break
            }
        }
        if (j < 2 || Math.floor(Math.random() * (stoneBase ? 5 : 4)) >= j) up = true
    } else if (below?.isAir) up = true

    // grow up
    if (up && neighboursEmpty(above) && above.above()?.isAir) {
        return () => {
            flower.setType('minecraft:chorus_plant')
            setFlower(above, age)
            return [above]
        }
    }

    // branch
    if (age < 4) {
        let tries = Math.floor(Math.random() * 4)
        if (stoneBase) tries++

        const targets: Block[] = []
        const used = new Set<number>()
        for (let i = 0; i < tries; i++) {
            const d = Math.floor(Math.random() * 4)
            if (used.has(d)) continue
            const t = HORIZONTAL[d](flower)
            if (t?.isAir && t.below()?.isAir && neighboursEmpty(t, OPPOSITE[d])) {
                used.add(d)
                targets.push(t)
            }
        }

        if (targets.length > 0) {
            return () => {
                flower.setType('minecraft:chorus_plant')
                for (const t of targets) setFlower(t, age + 1)
                return targets
            }
        }
    }

    return () => {
        setFlower(flower, 5)
        return []
    }
}

const collectFlowers = (start: Block, limit = 512): Block[] => {
    const seen = new Set<string>([`${start.x},${start.y},${start.z}`])
    const queue: Block[] = [start]
    const flowers: Block[] = []

    while (queue.length && seen.size < limit) {
        const b = queue.shift()!
        for (const n of [b.above(), b.below(), b.north(), b.south(), b.east(), b.west()]) {
            if (!n) continue
            const key = `${n.x},${n.y},${n.z}`
            if (seen.has(key)) continue
            seen.add(key)
            if (n.typeId === 'minecraft:chorus_plant') queue.push(n)
            else if (n.typeId === 'minecraft:chorus_flower') flowers.push(n)
        }
    }
    return flowers
}

const stepChorus = (pool: Block[], fx: boolean): boolean => {
    while (pool.length) {
        const i = Math.floor(Math.random() * pool.length)
        const flower = pool[i]
        pool[i] = pool[pool.length - 1]
        pool.pop()

        try {
            const plan = chorusPlan(flower)
            if (!plan) continue
            if (fx) puff(flower, true)
            pool.push(...plan())
            return true
        } catch { }
    }
    return false
}

function* creativeGrow(pool: Block[]): Generator<void, void, void> {
    for (let n = 0; n < CHORUS.CREATIVE_MAX_STEPS; n++) {
        if (!stepChorus(pool, n % CHORUS.CREATIVE_FX_EVERY === 0)) return
        yield
    }
}

const runChorus = (flowers: Block[], player: Player): GrowthPlan | undefined => {
    if (!flowers.some(canGrow)) return
    const pool = [...flowers]

    return () => {
        if (isCreative(player)) system.runJob(creativeGrow(pool))
        else {
            const cycles = randInt(CHORUS.SURVIVAL_CYCLES.MIN, CHORUS.SURVIVAL_CYCLES.MAX)
            for (let i = 0; i < cycles; i++) {
                if (!stepChorus(pool, true)) break
            }
        }
    }
}

const chorusFlower: Grower = (block, player) => runChorus([block], player)
const chorusPlant: Grower = (block, player) => runChorus(collectFlowers(block), player)

const GROWERS: Record<string, Grower> = {
    'minecraft:cactus': cactus,
    'minecraft:nether_wart': netherWart,
    'minecraft:vine': hanging,

    'minecraft:melon_stem': stem('minecraft:melon_block'),
    'minecraft:pumpkin_stem': stem('minecraft:pumpkin'),

    'minecraft:chorus_flower': chorusFlower,
    'minecraft:chorus_plant': chorusPlant,
}
