import { type Block, type BlockPermutation, type Entity, LocationOutOfWorldBoundariesError } from "@minecraft/server"
import { type StateName, clamp, isLightBlock, permOf, floorLoc, playSound, RUNTIME, sumLoc } from "../../lib"
import { extinguishedSources, type Entry, type Kind } from "./state"

export const cfg = RUNTIME.LIGHT
const { LIGHT_BLOCK, VANILLA_LIGHT, GRAVITY, SIDES, PLUS_3D, LIGHT_WIKI: light, FAIL_SOUND_INTERVAL, FAIL_PARTICLE, PARTICLE_OFFSET, SOUND_FAIL, PRIORITY, REDUCE_LIGHT, OBJECT_IGNORE_3D } = cfg
const LEVEL = 'qof:light_level' as StateName

export const clamp15 = (n: number) => clamp(n, 0, 15)
const isQofLight = (b: Block) => b.typeId === LIGHT_BLOCK
export const isLightable = (b: Block, liquid: boolean) => b.isAir || (liquid && b.typeId === 'minecraft:water' && b.permutation.getState('liquid_depth') === 0)
export const isFrame = (b: Block) => b.typeId === 'minecraft:frame' || b.typeId === 'minecraft:glow_frame'
export const shortId = (id: string) => id.split(':')[1]?.toLowerCase()

const lightPerms: BlockPermutation[] = []
const lightPerm = (level: number) => {
    const n = clamp15(level)
    return lightPerms[n] ??= permOf(LIGHT_BLOCK).withState(LEVEL, n)
}

const vanillaPerms: BlockPermutation[] = []
const vanillaPerm = (level: number) => {
    const n = clamp15(level)
    return vanillaPerms[n] ??= permOf(`${VANILLA_LIGHT}_${n}`)
}
export const permFor = (kind: Kind, level: number) => kind === 'vanilla' ? vanillaPerm(level) : lightPerm(level)

const vanillaIds = new Set([VANILLA_LIGHT, ...Array.from({ length: 16 }, (_, n) => `${VANILLA_LIGHT}_${n}`)])
const isVanillaLight = (b: Block) => vanillaIds.has(b.typeId)
export const levelOf = (b: Block): number => isVanillaLight(b)
    ? Number(b.typeId.slice(VANILLA_LIGHT.length + 1)) || 0
    : (b.permutation.getState(LEVEL) as number ?? 0)

export const nb = (b: Block, x: number, y: number, z: number) => {
    try { return b.offset({ x, y, z }) }
    catch { return undefined }
}
const isGravity = (id: string) => GRAVITY.has(id) || id.endsWith('_concrete_powder')
const isGap = (b?: Block) => !!b && (b.isAir || b.isLiquid || isLightBlock(b) || isVanillaLight(b))
const isFloating = (b: Block) => isGravity(b.typeId) && isGap(nb(b, 0, -1, 0))
const cactusBottom = (cactus: Block): Block | undefined => {
    let cur = cactus
    for (let i = 1; i < 3; i++) {
        const below = nb(cur, 0, -1, 0)
        if (below?.typeId !== 'minecraft:cactus') return cur
        cur = below
    }
    return nb(cur, 0, -1, 0)?.typeId === 'minecraft:cactus' ? undefined : cur
}

const inCactusZone = (block: Block) => {
    for (const [x, z] of SIDES) {
        for (let k = 0; k < 3; k++) {
            const cactus = nb(block, x, -k, z)
            if (cactus?.typeId !== 'minecraft:cactus') continue

            const bottom = cactusBottom(cactus)
            if (!bottom) {
                if (k === 0) return true
                continue
            }
            if (block.y <= bottom.y + 3 - 1) return true
        }
    }
    return false
}

export const needVanilla = (block: Block) =>
    nb(block, 0, 1, 0)?.typeId === 'minecraft:scaffolding' ||
    'minecraft:grass_path' === (nb(block, 0, -1, 0)?.typeId ?? '')

export const hasChoNeig = (block: Block) => PLUS_3D.some(o => {
    const id = nb(block, o.x, o.y, o.z)?.typeId
    if (!id) return false
    return OBJECT_IGNORE_3D.has(id)
})

export const lightKind = (block: Block): Kind => {
    if (hasChoNeig(block)) return 'skip'
    for (const o of PLUS_3D) {
        const n = nb(block, o.x, o.y, o.z)
        if (n && isFloating(n)) return 'skip'
    }

    if (needVanilla(block) || inCactusZone(block)) return 'vanilla'
    return 'qof'
}

export const ownsBlock = (block: Block, entry: Entry) => {
    const wutKind = entry.kind === 'qof'
        ? isQofLight(block)
        : isVanillaLight(block)

    return wutKind && (
        entry.placedLevel === undefined ||
        levelOf(block) === entry.placedLevel
    )
}

const HEAD_SUBMERSION = 0.25
const isWaterBlock = (block?: Block) => !!block && (
    block.isWaterlogged || block.typeId === 'minecraft:water' || block.typeId === 'minecraft:flowing_water'
)

const isLightInLiquid = (en: Entity) => {
    if (en.typeId !== 'minecraft:player') {
        if (en.isSwimming) return en.isInWater
        const block = en.dimension.getBlock(floorLoc(en.location))
        const above = block && nb(block, 0, 1, 0)
        return !!(above?.isLiquid || above?.isWaterlogged)
    }

    const point = en.isSwimming ? en.location : sumLoc(en.getHeadLocation(), { x: 0, y: HEAD_SUBMERSION, z: 0 })
    let block: Block | undefined
    try { block = en.dimension.getBlock(floorLoc(point)) }
    catch (e) {
        if (e instanceof LocationOutOfWorldBoundariesError) return false
        throw e
    }
    if (!block || !isWaterBlock(block)) return !!block?.isLiquid

    const depth = block.isWaterlogged ? 0 : block.permutation.getState('liquid_depth') ?? 0
    const height = (8 - (depth >= 8 ? 0 : depth)) / 9
    return point.y < block.y + height || isWaterBlock(nb(block, 0, 1, 0))
}

export const getItemLight = (id: string | undefined, en: Entity) => {
    if (!id) return 0

    const data = light[shortId(id)]
    if (!data) return 0
    if (data.inLiquid === undefined) return data.light ?? 0

    const inLiquid = isLightInLiquid(en)
    if (data.inLiquid === inLiquid) return data.light ?? 0

    return data.inLiquid ? 0 : null
}

export const updateExtinguishedEffect = (en: Entity, extinguished: boolean, tick: number) => {
    if (!extinguished) {
        extinguishedSources.delete(en.id)
        return
    }
    const { location, dimension } = en
    if (!extinguishedSources.has(en.id)) {
        dimension.spawnParticle(FAIL_PARTICLE, sumLoc(location, PARTICLE_OFFSET))
        extinguishedSources.add(en.id)
    }
    if (tick % FAIL_SOUND_INTERVAL === 0) playSound(dimension, location, SOUND_FAIL)
}

export const pickLight = (a: number, b: number): number => {
    let level = 0
    switch (PRIORITY) {
        case 'main':
            level = clamp15(a > 0 ? a : b)
            break
        case 'off':
            level = clamp15(b > 0 ? b : a)
            break
        case 'combined':
            level = clamp15(a + b)
            break
        case 'hypot':
            level = clamp15(Math.hypot(a, b))
            break
        case 'brightest':
        default:
            level = clamp15(a > b ? a : b)
            break
    }

    level *= REDUCE_LIGHT
    return level
}

