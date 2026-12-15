import { deferInteraction } from "../core/interaction"
import {
    type PlayerInteractWithBlockBeforeEvent,
    BlockPermutation, GameMode
} from "@minecraft/server"
import { COLORS } from "../_config"
import { checkPerm, createThrottle, disSqu, isCreative, reduceItem, RUNTIME, swing } from "../lib"

const { DEBUG } = RUNTIME
const throttled = createThrottle(2)
const DYES = new Map(COLORS.map(color => [`minecraft:${color}_dye`, color]))
const colorValue = new Set<string>([...COLORS, 'silver'])
const colorPrefix = new RegExp(`^(?:${[...colorValue].join('|')})_`)
const BASE: Record<string, string> = {
    hardened_clay: 'terracotta',
    glass: 'stained_glass',
    glass_pane: 'stained_glass_pane',
}

export const dye_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, block, itemStack, isFirstEvent } = data
    if (data.cancel || !itemStack) return

    const color = DYES.get(itemStack.typeId)
    if (!color) return

    const [namespace, name] = block.typeId.split(':')
    const family = BASE[name] ?? name.replace(colorPrefix, '')
    const shade = color === 'light_gray' && family === 'glazed_terracotta' ? 'silver' : color
    const target = `${namespace}:${shade}_${family}`
    if (target === block.typeId) return
    if (!checkPerm(player) || throttled(player.id, isFirstEvent)) return

    try { BlockPermutation.resolve(target) } catch { return }
    const { permutation, isWaterlogged, dimension, location } = block
    const states = permutation.getAllStates()

    deferInteraction(data, (hand, cur) => {
        let changed = false
        try {
            if (
                !player.isValid ||
                !checkPerm(player)
            ) return
            const mode = player.getGameMode()
            if (mode !== GameMode.Survival && mode !== GameMode.Creative) return
            if (player.dimension.id !== dimension.id || disSqu(player.location, location) > 64) return
            if (!block.permutation.matches(permutation.type.id, states) || block.isWaterlogged !== isWaterlogged) return

            if (cur?.typeId !== itemStack.typeId) return

            let next: BlockPermutation
            try {
                const base = BlockPermutation.resolve(target)
                const copy = base.getAllStates()

                for (const [name, value] of Object.entries(states)) {
                    if (!Object.prototype.hasOwnProperty.call(copy, name)) continue
                    if (typeof value === 'string' && colorValue.has(value)) continue
                    copy[name] = value
                }

                next = BlockPermutation.resolve(target, copy)
                if (next.matches(permutation.type.id, states)) return
            } catch { return }

            block.setPermutation(next)
            changed = true
            if (block.isWaterlogged !== isWaterlogged) block.setWaterlogged(isWaterlogged)
            if (
                !isCreative(player) &&
                !hand.write(cur.amount > 1
                    ? reduceItem(cur)
                    : undefined
                )
            ) throw new Error('dye update failed')

            changed = false
            swing(player, hand.hand)
        } catch (e) {
            if (changed) {
                block.setPermutation(permutation)
                if (block.isWaterlogged !== isWaterlogged) block.setWaterlogged(isWaterlogged)
            }
            if (DEBUG) console.warn('[DYE] failed to recolor block', e)
        }
    })
}
