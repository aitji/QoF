import {
    type Player,
    ItemLockMode, PlatformType,
    EquipmentSlot,
} from "@minecraft/server"
import { addItem, cache, getEqu, getInv, RUNTIME, swing } from "../lib"

const {
    OFFHAND: {
        DOUBLE_SNEAK_WINDOW_MOBILE, DOUBLE_SNEAK_WINDOW_CONSOLE,
        DOUBLE_SNEAK_WINDOW_DEFAULT
    }
} = RUNTIME

const SNEAK_WINDOW = {
    [PlatformType.Mobile]: DOUBLE_SNEAK_WINDOW_MOBILE as number,
    [PlatformType.Console]: DOUBLE_SNEAK_WINDOW_CONSOLE as number,
    [PlatformType.Desktop]: DOUBLE_SNEAK_WINDOW_DEFAULT as number
}

type SneakState = { lastSneakTick: number, wasSneaking: boolean }
const sneakState = new Map<string, SneakState>()

const stateOf = (id: string) => {
    let state = sneakState.get(id)
    if (!state) {
        state = { lastSneakTick: -999, wasSneaking: false }
        sneakState.set(id, state)
    }
    return state
}

export const offhand_playerLeave = (id: string) => sneakState.delete(id)
const swapItem = (player: Player) => {
    const equ = getEqu(player)
    if (!equ) return

    const mainhand = equ.getEquipment(EquipmentSlot.Mainhand)?.clone()
    const offhand = equ.getEquipment(EquipmentSlot.Offhand)?.clone()
    if (!mainhand && !offhand) return
    if (mainhand && mainhand.lockMode !== ItemLockMode.none) return
    if (offhand && offhand.lockMode !== ItemLockMode.none) return

    if (mainhand) swing(player, 'off')
    if (offhand) swing(player, 'main')

    try {
        if (!equ.setEquipment(EquipmentSlot.Offhand, mainhand)) return
        try {
            if (equ.setEquipment(EquipmentSlot.Mainhand, offhand)) return
        } catch {
            // unexpect error
            equ.setEquipment(EquipmentSlot.Mainhand, undefined)
            equ.setEquipment(EquipmentSlot.Offhand, undefined)

            addItem(player, mainhand)
            addItem(player, offhand)
        }

        // equ.setEquipment(EquipmentSlot.Offhand, offhand)
    } catch { }
}

// double sneak = swap
export const offhand_player = (player: Player, now: number) => {
    if (!RUNTIME.OFFHAND_COMPATIBILITY || !RUNTIME.OFFHAND.ENABLED) return
    const state = stateOf(player.id)
    const { isSneaking } = player

    const justReleased = state.wasSneaking && !isSneaking
    state.wasSneaking = isSneaking
    if (!justReleased) return

    const window = SNEAK_WINDOW[cache.getPlayer(player, 'platformType')] ?? DOUBLE_SNEAK_WINDOW_DEFAULT
    if (now - state.lastSneakTick <= window) {
        swapItem(player)
        state.lastSneakTick = -Infinity
    } else state.lastSneakTick = now
}