import { EntityDamageCause, EquipmentSlot, GameMode, type Dimension, type Player, type Vector3 } from "@minecraft/server"
import { cache, getEqu, isCreative, playSound, RUNTIME } from "../lib"

const { DEBUG, FARMGUARD: {
    SAFE_FALL, LOOKAHEAD_TICKS, REQUIRE_SAFE, MAX_SAFE_FALL,
    CHECK_INTERVAL, SLOW_FALLING, LANDING_OFFSETS,
    MIN_FEATHER_LEVEL, PROTECTED, FALL_DMG,
} } = RUNTIME

type FallState = { dimensionId: string, topY: number, block?: string }
const states = new Map<string, FallState>()

const hasFF = (player: Player) => {
    try {
        const boots = getEqu(player)?.getEquipment(EquipmentSlot.Feet)
        const ench = boots?.getComponent("minecraft:enchantable")?.getEnchantment("minecraft:feather_falling")
        return !!ench && ench.level >= MIN_FEATHER_LEVEL
    } catch { return false }
}

export const farmguard_playerLeave = (id: string) => states.delete(id)
export const farmguard_player = (player: Player) => {
    if (cache.getPlayer(player, "gameMode") === GameMode.Spectator) return states.delete(player.id)
    const { dimension, location, isOnGround } = player
    let state = states.get(player.id)
    if (!state || state.dimensionId !== dimension.id) {
        state = { dimensionId: dimension.id, topY: location.y }
        states.set(player.id, state)
    }

    const vec = player.getVelocity()
    if (isOnGround) {
        const dis = state.topY - location.y
        const proBl = state.block
        state.topY = location.y
        state.block = undefined

        if (proBl) land(player, location, vec.y, dis, proBl)
        if (vec.x ** 2 + vec.z ** 2 <= 0.0025) return
    } else {
        state.topY = Math.max(state.topY, location.y)
        if (vec.y >= 0) return
    }

    const canSneak = player.isSneaking && state.topY - location.y <= MAX_SAFE_FALL
    if (REQUIRE_SAFE && !canSneak && !hasFF(player)) return

    const effect = player.getEffect(SLOW_FALLING)
    if (effect && (!state.block || effect.duration >= CHECK_INTERVAL)) return

    const landing = findProtected(dimension, location, vec, isOnGround)
    if (!landing) return

    const conY = landing.block.y + landing.faceLocation.y
    if (REQUIRE_SAFE && canSneak && state.topY - conY > MAX_SAFE_FALL && !hasFF(player)) return

    player.addEffect(SLOW_FALLING, CHECK_INTERVAL, { showParticles: false })
    if (!isOnGround) {
        const firstGuard = !state.block
        state.block = landing.block.typeId
        if (DEBUG && firstGuard) dimension.spawnParticle('minecraft:redstone_ore_dust_particle', landing.block.center())
    }
}

function findProtected(dim: Dimension, loc: Vector3, vec: Vector3, onGround: boolean) {
    const tick = onGround ? LOOKAHEAD_TICKS : CHECK_INTERVAL + LOOKAHEAD_TICKS
    const drop = onGround ? 0.5 : -vec.y * tick + 1.5
    const dx = vec.x * tick
    const dy = -drop - 0.05
    const dz = vec.z * tick

    const maxDis = Math.hypot(dx, dy, dz)
    const dir = { x: dx / maxDis, y: dy / maxDis, z: dz / maxDis }

    for (const [x, z] of LANDING_OFFSETS) {
        const origin = { x: loc.x + x, y: loc.y + 0.05, z: loc.z + z }
        try {
            const hit = dim.getBlockFromRay(origin, dir, {
                maxDistance: maxDis,
                includePassableBlocks: false,
                includeLiquidBlocks: true,
            })

            if (hit && PROTECTED.has(hit.block.typeId)) return hit
        } catch { continue }
    }
}

function land(player: Player, location: Vector3, vy: number, distance: number, blockTypeId: string) {
    const fx = PROTECTED.get(blockTypeId)
    if (!fx) return

    const { dimension } = player
    const dmg = Math.ceil(distance - SAFE_FALL)
    if (dmg <= 0) return playSound(dimension, location, { ...fx.sound, VOLUME: 0.1 })

    player.applyDamage(dmg, { cause: EntityDamageCause.fall })
    dimension.spawnParticle(fx.particle, { ...location, y: location.y - vy })
    playSound(dimension, location, fx.sound)
    if (!isCreative(player)) playSound(dimension, location, distance > FALL_DMG.BLOCKS ? FALL_DMG.BIG : FALL_DMG.SMALL)
}
