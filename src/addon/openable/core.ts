import { claimInteraction, deferInteraction, interactionKey } from "../../core/interaction"
import {
    type PlayerInteractWithBlockBeforeEvent,
    type PlayerInteractWithBlockAfterEvent,
    type EntityHitBlockAfterEvent,
    type Block, type Dimension,
    type Vector3, GameMode, system,
} from "@minecraft/server"
import { cache, checkPerm, createThrottle, disSqu, RUNTIME } from "../../lib"
import { cfg, Kind, flag, isIron, kindOf, setOpen } from "./lib"
import { doorLower, findLinked } from "./link"
import { Played, playKnock, playLinkedSounds, playOnce, playToggleSound, ringBell } from "./sound"

const KIND_ON: Record<Kind, boolean> = { door: cfg.DOOR, gate: cfg.GATE, trapdoor: cfg.TRAPDOOR }
const throttled = createThrottle(5)
type NativeToggle = { apply: () => void }
const nativeToggles = new Map<string, Map<string, NativeToggle>>()
export const openable_playerLeave = (id: string) => nativeToggles.delete(id)

// auto close
type Tracked = { dim: Dimension, loc: Vector3, center: Vector3, since: number }
const opened = new Map<string, Tracked>()
const keyOf = (dim: Dimension, loc: Vector3) => `${dim.id}|${loc.x}|${loc.y}|${loc.z}`
let nextScan = 0

const track = (b: Block, tick: number) => {
    const kind = kindOf(b.typeId)
    if ((kind !== "door" && kind !== "gate") || flag(b, "upper_block_bit")) return

    opened.set(
        keyOf(b.dimension, b.location), {
        dim: b.dimension,
        loc: b.location,
        center: b.center(),
        since: tick
    })
}

// caller
export const openable_pending = (tick: number) => {
    if (opened.size === 0 || tick < nextScan) return
    nextScan = tick + 20

    const players = cache.getCachedPlayers()
    const range = cfg.AUTO_CLOSE_RADIUS ** 2
    const played: Played[] = []

    for (const [key, e] of opened) {
        let b: Block | undefined
        try { b = e.dim.getBlock(e.loc) } catch { }

        const kind = kindOf(b?.typeId)
        if (!b || !kind || !flag(b, "open_bit")) {
            opened.delete(key)
            continue
        }
        if (tick - e.since < cfg.AUTO_CLOSE_DELAY) continue

        const near = players.some(p => p.dimension.id === e.dim.id && disSqu(p.location, e.center) <= range)
        if (near) continue

        setOpen([b], false)
        playOnce(played, e.dim, e.loc, b.typeId, kind, false)
        opened.delete(key)
    }
}

// events
export const openable_entityHitBlock = (event: EntityHitBlockAfterEvent) => playKnock(event.hitBlock, event.damagingEntity)
export const openable_playerInteractWithBlockAfter = (event: PlayerInteractWithBlockAfterEvent) => {
    const pending = nativeToggles.get(event.player.id)
    if (!pending) return
    const key = interactionKey(event)
    const toggle = pending.get(key)
    if (!toggle) return
    pending.delete(key)
    if (pending.size === 0) nativeToggles.delete(event.player.id)
    try {
        if (checkPerm(event.player)) toggle.apply()
    } catch (e) { if (RUNTIME.DEBUG) console.warn(`[QoF openable] ${e}`) }
}

export const openable_playerInteractWithBlock = (event: PlayerInteractWithBlockBeforeEvent) => {
    const { block, player, isFirstEvent } = event

    const kind = kindOf(block.typeId)
    if (!kind || !KIND_ON[kind]) return
    if (!checkPerm(player)) return
    const mode = cache.getPlayer(player, 'gameMode')
    if (mode !== GameMode.Survival && mode !== GameMode.Creative) return

    const iron = isIron(block.typeId)
    if (iron && cfg.IRON_BY_HAND && throttled(player.id, isFirstEvent, block)) return
    if (player.isSneaking) return
    if (iron && !cfg.IRON_BY_HAND) return

    const base = kind === "door" ? doorLower(block) : block
    const willOpen = !flag(base, "open_bit")

    let linked: Block[] = []
    try { linked = findLinked(base, kind) }
    catch { }

    const targets = linked.map(b => ({ block: b, permutation: b.permutation }))
    const { dimension, location, typeId } = base
    const permutation = base.permutation
    const waterlogged = base.isWaterlogged
    const apply = () => {
        if (!base.isValid) return
        const states = permutation.getAllStates()
        if (!iron) {
            states.open_bit = willOpen
            if (kind === "gate") {
                delete states.direction
                delete states['minecraft:cardinal_direction']
            }
        }
        if (!base.permutation.matches(typeId, states) || base.isWaterlogged !== waterlogged) return
        if (targets.some(({ block: b, permutation: p }) =>
            !b.isValid || !b.permutation.matches(p.type.id, p.getAllStates()))) return
        if (iron) {
            setOpen([base], willOpen)
            playToggleSound(dimension, location, typeId, kind, willOpen)
        }

        if (linked.length) {
            let src: Block | undefined
            if (kind === "gate" && willOpen) {
                try { src = dimension.getBlock(location) }
                catch { }
            }

            setOpen(linked, willOpen, src)
            playLinkedSounds(dimension, location, linked, kind, willOpen)
        }

        if (cfg.AUTO_CLOSE) {
            if (willOpen) {
                const tick = system.currentTick
                for (const b of [base, ...linked]) track(b, tick)
            } else {
                for (const b of [base, ...linked]) opened.delete(keyOf(b.dimension, b.location))
            }
        }

        if (willOpen && kind === "door" && cfg.SHOP_BELL) ringBell(dimension, location)
    }

    if (iron) return deferInteraction(event, apply, { cancelVanilla: event.itemStack !== undefined })

    if (!claimInteraction(event)) return
    const key = interactionKey(event)
    const pending = nativeToggles.get(player.id) ?? new Map<string, NativeToggle>()
    const toggle = { apply }
    pending.set(key, toggle)
    nativeToggles.set(player.id, pending)
    system.runTimeout(() => {
        if (pending.get(key) === toggle) pending.delete(key)
        if (nativeToggles.get(player.id) === pending && pending.size === 0) nativeToggles.delete(player.id)
    }, 1)
}
