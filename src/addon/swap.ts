import {
    type Player,
    ItemLockMode, PlatformType,
    EquipmentSlot,
} from "@minecraft/server"
import { cache, getEqu, RUNTIME, swing } from "../lib"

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
    const equippable = getEqu(player)
    if (!equippable) return

    const mainhand = equippable.getEquipment(EquipmentSlot.Mainhand)?.clone()
    const offhand = equippable.getEquipment(EquipmentSlot.Offhand)?.clone()
    if (mainhand && mainhand.lockMode !== ItemLockMode.none) return
    if (offhand && offhand.lockMode !== ItemLockMode.none) return
    if (!mainhand && !offhand) return

    if (mainhand) swing(player, 'off')
    if (offhand) swing(player, 'main')

    equippable.setEquipment(EquipmentSlot.Mainhand, offhand)
    equippable.setEquipment(EquipmentSlot.Offhand, mainhand)
}

// double sneak = swap
export const offhand_player = (player: Player, now: number) => {
    const state = stateOf(player.id)
    const { isSneaking } = player

    const justReleased = state.wasSneaking && !isSneaking
    state.wasSneaking = isSneaking
    if (!justReleased) return

    const window = SNEAK_WINDOW[cache.getPlayer(player, 'platformType')] ?? DOUBLE_SNEAK_WINDOW_DEFAULT
    if (now - state.lastSneakTick <= window) {
        swapItem(player)
        state.lastSneakTick = 0
    } else state.lastSneakTick = now
}