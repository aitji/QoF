import { system, world, type Player } from "@minecraft/server"
import { RUNTIME } from "./_store"
import * as debug from "./core/debug"
import * as cache from "./core/cache"
import * as swing from "./core/swing"
import * as pickup from "./core/pickup"
import { gateClaimedInteraction, interaction_playerLeave, isInteractionHandled } from "./core/interaction"
import * as throttle from "./core/throttle"

// light
import * as light from "./addon/light/core"
import * as light_patcher from "./addon/light/patcher"
// water
import * as concrete from "./addon/water/entity"
import * as cauldron from "./addon/water/cauldron"
import * as splash from "./addon/water/splash"
// misc
import * as anvil from "./addon/anvil"
import * as composter from "./addon/composter"
import * as chest from "./addon/chest/core"
import * as offhand from "./addon/swap"
import * as harvest from "./addon/harvest"
import * as openable from "./addon/openable/core"
import * as waxedOff from "./addon/waxedOff"
import * as loots from "./addon/loot_tables/core"
import * as bonemeal from "./addon/bonemeal"
import * as farmguard from "./addon/farmguard"
import * as brush from "./addon/brush"
import * as dye from "./addon/dye"
import * as sponge from "./addon/water/sponge"

const {
    LIGHT, WATER_CONCRETE, CARRIED_CHEST, COMPOSTER, OPENABLE,
    REPAIR_ANVIL, WAXED_OF, WATER_CAULDRON, BONEMEAL, HARVEST,
    DEBUG, FARMGUARD, BRUSH_CLEANING, BLOCK_DYE
} = RUNTIME
const hopperComposter = COMPOSTER.ENABLED && COMPOSTER.WORK_WITH_HOPPER

type Hook<A extends unknown[]> = [enabled: boolean, handler: (...args: A) => void]
const enabledOnly = <A extends unknown[]>(hooks: Hook<A>[]) => hooks.filter(([enabled]) => enabled).map(([, handler]) => handler)

// gate-keeper
const on = <E extends object>(signal: { subscribe(callback: (event: E) => void): unknown }, hooks: Hook<[E]>[]) => {
    const handlers = enabledOnly(hooks)
    if (handlers.length === 0) return

    signal.subscribe(event => {
        if (!RUNTIME.OFFHAND_COMPATIBILITY && (event as { handSlot?: unknown }).handSlot === "Offhand") return
        for (const handle of handlers) {
            if (
                isInteractionHandled(event) ||
                (event as { cancel?: boolean }).cancel
            ) break

            try { handle(event) }
            catch (e) { console.warn(`§7§oQoF/${handle.name} §c${e}`) }
        }
    })
}

// tick
system.run(() => {
    // init
    const everyTick = enabledOnly<[number]>([
        [LIGHT.CLEAR_PLACEMENT, light.light_updateView],
        [true, light.light_pending],
        [LIGHT.ENABLED, light.light_processFrames],
        [LIGHT.ENABLED, light.light_entities],
        [WATER_CONCRETE.ENABLED, concrete.powder_pending],
        [WATER_CONCRETE.ENABLED, splash.splash_pending],
        [hopperComposter, composter.composter_pending],
        [OPENABLE.ENABLED && OPENABLE.AUTO_CLOSE, openable.openable_pending],
    ])
    const perPlayer = enabledOnly<[Player, number]>([
        [LIGHT.ENABLED, light.light_player],
        [FARMGUARD.ENABLED, farmguard.farmguard_player],
        [CARRIED_CHEST.ENABLED, chest.chest_player],
        [RUNTIME.OFFHAND.ENABLED, offhand.offhand_player]
    ])

    // init player loop
    if (CARRIED_CHEST.ENABLED) { // <swap logic when module>1
        for (const player of cache.getCachedPlayers()) chest.chest_loadCarry(player)
    }

    // interval loop
    system.runInterval(() => {
        const tick = system.currentTick
        const players = cache.getCachedPlayers()
        const isCacheUp = tick % 1200 === 0

        for (const run of everyTick) {
            try { run(tick) }
            catch (e) { if (DEBUG) console.warn(`§c[QoF iet] ${run.name}§7 ${e}`) }
        }

        for (const player of players) {
            if (!player.isValid) continue
            for (const run of perPlayer) {
                try { run(player, tick) }
                catch (e) { if (DEBUG) console.warn(`§c[QoF iep] ${run.name} §7${e}`) }
            }
            if (isCacheUp) cache.update("player", player.id, { permissionLevel: player.playerPermissionLevel })
        }

        light.light_flush()
        if (DEBUG) debug.debug_pending()
    }, RUNTIME.INTERVAL_DELAY)
})

// world handlers
on(world.afterEvents.entityDie, [
    [CARRIED_CHEST.ENABLED,
    ((d) =>
        cache.getGameRule('keepInventory') === false &&
        d.deadEntity?.typeId === 'minecraft:player' &&
        chest.chest_entityDie(d)
    )],
    [true, ((d) => (cache.getGameRule("doMobLoot") === true) && loots.loots_entityDie(d))]
])

on(world.afterEvents.entityRemove, [
    [LIGHT.ENABLED, light.light_entityRemove],
    [WATER_CONCRETE.ENABLED, concrete.powder_entityRemove],
    [true, pickup.helper_entityRemove],
])
on(world.afterEvents.playerPlaceBlock, [
    [true, light.light_playerPlaceBlock],
    [LIGHT.ENABLED, light_patcher.light_playerPlaceBlock],
    [CARRIED_CHEST.ENABLED, chest.chest_playerPlaceBlock],
    [hopperComposter, composter.composter_playerPlaceBlock],
    [DEBUG, debug.debug_playerPlaceBlock],
])
on(world.afterEvents.playerBreakBlock, [[HARVEST.ENABLED, harvest.harvest_playerBreakBlockAfter]])
on(world.beforeEvents.playerBreakBlock, [
    [LIGHT.ENABLED, light.light_playerBreakBlock],
    [HARVEST.ENABLED, harvest.harvest_playerBreakBlock],
])
on(world.beforeEvents.playerInteractWithBlock, [
    [true, gateClaimedInteraction],
    [LIGHT.ENABLED, light_patcher.light_playerInteractWithBlock], // patcher
    [BRUSH_CLEANING.ENABLED, brush.brush_playerInteractWithBlock],
    [BLOCK_DYE.ENABLED, dye.dye_playerInteractWithBlock],
    [WATER_CAULDRON.ENABLED, sponge.sponge_playerInteractWithBlock],
    [REPAIR_ANVIL.ENABLED, anvil.anvil_playerInteractWithBlock],
    [COMPOSTER.ENABLED, composter.composter_playerInteractWithBlock],
    [CARRIED_CHEST.ENABLED, chest.chest_playerInteractWithBlock],
    [OPENABLE.ENABLED, openable.openable_playerInteractWithBlock],
    [WAXED_OF.ENABLED, waxedOff.waxedOff_playerInteractWithBlock],
    [WATER_CAULDRON.ENABLED, cauldron.cauldron_playerInteractWithBlock],
    [WATER_CONCRETE.ENABLED, splash.splash_playerInteractWithBlock],
    [BONEMEAL.ENABLED, bonemeal.bonemeal_playerInteractWithBlock],
])
on(world.afterEvents.playerInteractWithBlock, [
    [OPENABLE.ENABLED, openable.openable_playerInteractWithBlockAfter],
    [BONEMEAL.ENABLED, bonemeal.bonemeal_playerInteractWithBlockAfter],
])
on(world.afterEvents.entitySpawn, [
    [WATER_CONCRETE.ENABLED, concrete.powder_entitySpawn],
    [DEBUG, debug.debug_entitySpawn],
])
on(world.afterEvents.playerSpawn, [
    [true, cache.player_track_start],
    [CARRIED_CHEST.ENABLED, chest.chest_playerSpawn],
    [true, ({ player, initialSpawn }) => {
        if (!initialSpawn) return
        cache.player_init_update(player)
    }],
])
on(world.afterEvents.playerLeave, [
    [true, cache.player_track_stop],
    [true, ({ playerId: id }) => {
        light.light_removeSource(id)
        if (LIGHT.CLEAR_PLACEMENT) light.forgetPlayerView(id)
        chest.chest_playerLeave(id)
        brush.brush_playerLeave(id)
        swing.swing_playerLeave(id)
        farmguard.farmguard_playerLeave(id)
        throttle.throttle_playerLeave(id)
        offhand.offhand_playerLeave(id)
        openable.openable_playerLeave(id)
        anvil.anvil_playerLeave(id)
        bonemeal.bonemeal_playerLeave(id)
        interaction_playerLeave(id)
    }],
])
on(world.afterEvents.playerHotbarSelectedSlotChange, [[true, cache.player_playerHotbarSelectedSlotChange]])
on(world.afterEvents.playerDimensionChange, [[true, ({ player }) => light.light_removeSource(player.id)]])
on(world.afterEvents.playerGameModeChange, [[true, cache.player_gamemode_update]])
on(world.afterEvents.gameRuleChange, [[true, cache.gamerule_update]])
on(world.afterEvents.pistonActivate, [[hopperComposter, composter.composter_pistonActivate]])

if (OPENABLE.ENABLED && OPENABLE.KNOCK) {
    world.afterEvents.entityHitBlock.subscribe(
        openable.openable_entityHitBlock,
        { entityTypes: ["minecraft:player"] }
    )
}

on(world.afterEvents.projectileHitBlock, [[WATER_CONCRETE.ENABLED, (d) => splash.projectileHit(d.projectile, d.getBlockHit()?.block?.location, d.dimension)]])
on(world.afterEvents.projectileHitEntity, [[WATER_CONCRETE.ENABLED, (d) => splash.projectileHit(d.projectile, d.getEntityHit()?.entity?.location, d.dimension)]])

// core routes
world.beforeEvents.entityItemPickup.subscribe(pickup.helper_entityItemPickup)
system.afterEvents.scriptEventReceive.subscribe(debug.debug_scriptEventReceive)
system.beforeEvents.startup.subscribe((data) => {
    debug.debug_startup(data)
    if (LIGHT.ENABLED) light.light_startup(data)
})
