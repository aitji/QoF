import {
    type Player, type PlayerPlaceBlockAfterEvent, type ScoreboardObjective,
    type ScriptEventCommandMessageAfterEvent, type StartupEvent,
    type EntitySpawnAfterEvent,

    CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus,
    DisplaySlotId, ItemStack, system, world
} from "@minecraft/server"
import { clamp, getInv, getHeld, RUNTIME, StateName, swing } from "../lib"
const { DEBUG, DISABLED_COMMANDFEEDBACK } = RUNTIME
import * as cache from "./cache"

const QOF_INFORMATION = {
    version: { qof: '1.7.4' },
    license: 'QoF Noncommercial License 1.0',
    dependencies: { '@minecraft/server': '^2.12.0' },
    authors: ['aitji', 'pickerth-12'],
    url: 'https://github.com/aitji/QoF'
}

// small helper
let dyp: ScoreboardObjective | null = null
let message: string[]
const getDypObjective = () => {
    if (dyp) return dyp
    dyp = world.scoreboard.getObjective("dyp") || world.scoreboard.addObjective("dyp", "Dynamic Props")
    return dyp
}
const score = (k: string, v: number) => {
    const obj = getDypObjective()
    try { obj.setScore(k, v) } catch { obj.addScore(k, v) }
}

type Players = {
    id: string
    typeId: string
}[]

export const getPlayers = (players: Players) => players.map(p => world.getEntity(p.id) as Player)

system.run(() => {
    if (DISABLED_COMMANDFEEDBACK) world.gameRules.sendCommandFeedback = false

    // pre build ---
    const { version, license, dependencies, authors, url } = QOF_INFORMATION
    type FeatureModule = { ENABLED: boolean }
    const isFeatureModule = (v: unknown): v is FeatureModule => typeof v === 'object' && v !== null && 'ENABLED' in v
    const features = Object.entries(RUNTIME).filter(([_, v]) => isFeatureModule(v)) as [string, FeatureModule][]
    const FL = features.map(([key, { ENABLED }]) => ` §7- §f${key}: ${ENABLED ? '§eEnabled' : '§gDisabled'}`)

    message = [
        `§eQ§fuality §eo§ff §eF§feature §r§7v${version.qof}`,
        '',
        `§fLicense: §e${license}`,
        `§fAuthors: §e${authors.join(', ')}`,
        `§fDebug: §e${RUNTIME.DEBUG}`,
        `§fURL: §g${url}`,
        '',
        `§fFeatures §7(§e${features.filter(([_, v]) => v.ENABLED).length}§7/§e${features.length}§7):`,
        ...FL,
        '',
        `§fDependencies:`,
        ...Object.entries(dependencies).map(([pkg, ver]) => ` §7- ${pkg} §e${ver}`)
    ]
    // ---

    if (DEBUG) {
        /* @stable not support watchdog killer
        const host = world.getPlayers().find(e => e.id === "-4294967295")
        system.beforeEvents.watchdogTerminate.subscribe((d) => {
            if (host && host.clientSystemInfo.memoryTier === MemoryTier.High) d.cancel = true

            const msg = `§c[o7]... §7${d.terminateReason}`
            console.warn(msg)
            world.sendMessage(msg)
        })*/

        const greet = `§7qof reloaded\n§8${world.getAllPlayers().map(e => ` ${e.name} = ${e.id} §7(${e.clientSystemInfo.platformType})`).join('\n§8 ')}`
        world.sendMessage(greet)
        // console.log(greet) // ok nvm i hate this
    }
})

let lastTime = ''
export const debug_pending = () => {
    const obj = getDypObjective()
    try { world.scoreboard.setObjectiveAtDisplaySlot(DisplaySlotId.Sidebar, { objective: obj }) }
    catch { }

    const ids = world.getDynamicPropertyIds()
    const bytes = world.getDynamicPropertyTotalByteCount()
    // uncomment this for better performant
    // if (lastTime && obj.hasParticipant(lastTime)) obj.removeParticipant(lastTime)
    // else {
    const par = obj.getParticipants()
    for (const p of par) {
        const { displayName } = p
        if (!displayName.startsWith(`§t§i§m§e§7`)) continue
        else obj.removeParticipant(displayName)
    }
    // }

    const d = new Date(Date.now() + 7 * 60 * 60 * 1000) // < this is my time
    lastTime = `§t§i§m§e§7§8| ${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}:${d.getUTCSeconds().toString().padStart(2, '0')}`
    score("§eTotal props", ids.length)
    score("§eTotal bytes", bytes)
    score(lastTime, 0)
    const chest = ['overworld', 'nether', 'the_end'].reduce((a, e) => a + cache.getCachedDimension(e)!.getEntities({ type: 'qof:chest' }).length, 0)
    score(`§8| chest`, chest ?? 0)

    for (const id of ids) {
        const val = world.getDynamicProperty(id)
        score(`§t§i§m§e§7§7${id.slice(0, 16)}`, typeof val === "number" ? val : typeof val === "boolean" ? (val ? 1 : 0) : typeof val === "string" ? val.length : typeof val === "object" ? 1 : -1)
    }
}

const PREFIX = 'qof:' // kept ":"
const MB_1 = 1048576
const to3 = (i: number) => i.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
const logAs = (msg: string, log: string) => {
    if (log === "console") console.log(msg)
    else world.sendMessage(msg)
}

export const debug_startup = (event: StartupEvent) => {
    const reg = event.customCommandRegistry

    reg.registerCommand({
        name: `${PREFIX}info`,
        description: 'get infomation about Quality of Feature',
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false
    }, (origin) => {
        const player = origin.sourceEntity as Player
        if (player?.typeId !== 'minecraft:player')
            return { status: CustomCommandStatus.Failure, message: "origin not player" }

        player.sendMessage(message.join("\n"))

        return { status: CustomCommandStatus.Success }
    })

    if (!DEBUG) return

    /*@stable not support enum
    reg.registerEnum(`${PREFIX}dyp_action`, ['list', 'list-value', 'bulk'])
    reg.registerEnum(`${PREFIX}log`, ['world', 'console'])
    reg.registerEnum(`${PREFIX}components`, ['item', 'block'])
    */

    type dypActionType = "list" | "list-value" | "bulk"
    type logType = "world" | "console"
    type componentsType = "item" | "block"

    // dyp
    reg.registerCommand({
        name: `${PREFIX}dyp`,
        description: `dynamic property action tools`,
        optionalParameters: [
            { name: 'dyp_action', type: CustomCommandParamType.String },
            { name: 'log', type: CustomCommandParamType.String }
        ],
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: true
    }, (_, dyp_action: dypActionType, log: logType) => {

        const ids = world.getDynamicPropertyIds()
        const len = ids.length
        const total = world.getDynamicPropertyTotalByteCount()
        let msg = `There is ${len} world dynamic property in the list:\n§7> usaged: ${to3(total)}/${to3(MB_1)} §8(${((total / MB_1) * 100).toFixed(2)}%%)§7\n\n`

        switch (dyp_action) {
            case 'list': {
                ids.forEach((id, i) => msg += `§8${i + 1} §7${id}\n`)
                break
            }

            case 'bulk':
                world.clearDynamicProperties()
                const obj = world.scoreboard.getObjective('dyp')
                system.run(() => obj?.getParticipants().forEach(e => obj.removeParticipant(e)))
                msg = '§7dynamic property has been removed'
                break
            case 'list-value':
            default:
                ids.forEach((id, i) => msg += `§8${i + 1} §7${id} §e${world.getDynamicProperty(id)}\n`)
                break
        }

        logAs(msg, log)
        return { status: CustomCommandStatus.Success, message: 'yay' }
    })

    // cache
    reg.registerCommand({
        name: `${PREFIX}cache`,
        description: `get cache from player/world`,
        optionalParameters: [
            { name: 'player', type: CustomCommandParamType.PlayerSelector },
            { name: 'log', type: CustomCommandParamType.String }
        ],
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: true
    }, (_, players: Players, log: logType) => {
        let msg = ''
        if (!players) {
            const data = cache.worldData
            msg = `There is ${data.size} world data §7(cache)§r in the list\n`

            for (const [, value] of data) {
                for (const category in value) {
                    msg += `§8| §7${category}\n`
                    const entry = Object.entries(value[category as "gamerule"])

                    let index = 1
                    for (const [key, val] of entry) msg += `  §8${index++}. §7${key}=§e${val}§r\n`
                }
            }
        } else {
            const plr = getPlayers(players)
            const data = cache.playerData
            msg = `There is ${data.size} player data §7(cache)§r in the list\n`
            let index = 0
            for (const player of plr) {
                if (!player) continue
                index++
                const pdata = data.get(player.id)!

                msg += `§8| §7`
                msg += cache.playerDataKeys.map(k => `${k}=§e${pdata[k]}§7`).join(', ')
                msg += `\n`
            }
        }

        logAs(msg, log)
        return { status: CustomCommandStatus.Success, message: 'yay' }
    })

    // components
    reg.registerCommand({
        name: `${PREFIX}components`,
        description: `dump the block/item components list`,
        optionalParameters: [
            { name: 'type', type: CustomCommandParamType.String },
            { name: 'log', type: CustomCommandParamType.String }
        ],
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: true
    }, (origin, types: componentsType, log: logType) => {
        const player = origin.sourceEntity as Player
        if (player?.typeId !== 'minecraft:player') return { status: CustomCommandStatus.Failure, message: "origin not player" }

        let msg = '' // messy, look away
        switch (types) {
            case 'block':
                const target = player.getBlockFromViewDirection({ includeLiquidBlocks: true, includePassableBlocks: true, maxDistance: 12 })
                if (!target?.block) return { status: CustomCommandStatus.Failure, message: 'cannot find target block in player direction within 12 blocks' }
                let v = target?.block.getComponents()
                msg = `There is ${v.length} components type in this block\n§7TypeId: §e${target.block.typeId}\n§7Face: §e${target.face}\n§7FaceLoc: §e${target.faceLocation.x.toFixed(2)}, ${target.faceLocation.y.toFixed(2)}, ${target.faceLocation.z.toFixed(2)}\n§7Tags: §e${target.block?.getTags()?.join(', ')}\n\n§7components:\n`
                msg += v.map((e, i) => `§8${i + 1}. §7${e.typeId}`).join('\n')
                break
            case 'item':
            default:
                const item = getHeld(player)
                if (!item) return { status: CustomCommandStatus.Failure, message: 'cannot find item in mainhand' }
                let v2 = item.getComponents()
                msg = `There is ${v2.length} components type in this item\n§7TypeId: §e${item.typeId}\n§7NameTag: §e${item?.nameTag ?? '[null]'}\n§7Tags: §e${item.getTags().join(', ')}\n\n§7components:\n`
                msg += v2.map((e, i) => `§8${i + 1}. §7${e.typeId}`).join('\n')
                break
        }

        logAs(msg, log)
        return { status: CustomCommandStatus.Success, message: 'yay' }
    })

    // light damp
    reg.registerCommand({
        name: `${PREFIX}dampening`,
        description: `set dampening block placement`,
        optionalParameters: [
            { name: 'light_dampening', type: CustomCommandParamType.Integer }
        ],
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: true
    }, (origin, light_dampening: number) => {
        const player = origin.sourceEntity as Player
        if (player?.typeId !== 'minecraft:player') return { status: CustomCommandStatus.Failure, message: "origin not player" }

        const inv = getInv(player)!
        system.run(() => {
            const item = new ItemStack('qof:light_damp_dev', 1)
            item.nameTag = `§r§fLight Dampening: ${clamp(light_dampening, 0, 15)}`
            item.setLore([`§r§7Light Dampening: ${clamp(light_dampening, 0, 15)}`])
            inv.container?.addItem(item)
        })
        return { status: CustomCommandStatus.Success, message: 'yay' }
    })

    // tick
    reg.registerCommand({
        name: `${PREFIX}tick`,
        description: `query qof ticking area check`,
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: true
    }, (origin) => {
        const tick = world.tickingAreaManager
        system.run(() => world.sendMessage(`§7Current qof's ticking area usage: ${tick.chunkCount}/${tick.maxChunkCount}:\n${tick.getAllTickingAreas().map((e, i) => `§8${i + 1}. §7${e.identifier} §6${e.dimension.id}, §c [${e.boundingBox.min.x}, ${e.boundingBox.min.y}, ${e.boundingBox.min.z}], §b[${e.boundingBox.max.x}, ${e.boundingBox.max.y}, ${e.boundingBox.max.z}]`)}`))
        return { status: CustomCommandStatus.Success, message: 'yay' }
    })

    // swing
    reg.registerCommand({
        name: `${PREFIX}swing`,
        description: `swing player hand`,
        mandatoryParameters: [
            { name: 'player', type: CustomCommandParamType.PlayerSelector },
        ],
        optionalParameters: [
            { name: 'swing', type: CustomCommandParamType.String }
        ],
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: true
    }, (_, players: Players, hand: 'main' | 'off' | 'both') => {
        if (!players) return { status: CustomCommandStatus.Failure, message: 'no player?' }
        if (!['main', 'off', 'both'].includes(hand)) return { status: CustomCommandStatus.Failure, message: 'incorrect hand type' }

        system.run(() => {
            for (const player of getPlayers(players)) {
                if (!player) continue
                swing(player, hand)
                player.sendMessage(`§7${player.nameTag} /${hand}`)
            }
        })

        return { status: CustomCommandStatus.Success, message: 'yay' }
    })
}

export const debug_playerPlaceBlock = (data: PlayerPlaceBlockAfterEvent) => {
    const { player, block } = data

    if (block && block.typeId === 'qof:light_damp_dev') {
        const item = getHeld(player)
        if (!item) return
        const lore = item.getLore()[0]
        if (!lore) return
        const damp = clamp(parseInt(lore.slice("§r§7Light Dampening: ".length)), 0, 15)
        if (!damp) return

        block.setPermutation(block.permutation.withState('qof:light_dampening' as StateName, damp))
    }
}

export const debug_scriptEventReceive = (data: ScriptEventCommandMessageAfterEvent) => {
    const player = data.sourceEntity as Player
    const { id, message } = data
    if (!player) return

    if (id === 'qof:swing') {
        swing(player, message as 'main' | 'off' | 'both')
        player.sendMessage(`§7${player.nameTag} ${message}`)
    }
}

export const debug_entitySpawn = (data: EntitySpawnAfterEvent) => {
    const { entity } = data
    if (!entity || entity.typeId !== 'minecraft:item') return
    entity.nameTag = '§e!'
}