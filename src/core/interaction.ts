import {
    EntityComponentTypes, EquipmentSlot, GameMode,
    ItemComponentTypes, PlayerPermissionLevel, system,
    type ItemStack, type Player, type PlayerInteractWithBlockBeforeEvent,
} from "@minecraft/server"
import { RUNTIME } from "../_store"
import { getPlayer } from "./cache"
const { DEBUG } = RUNTIME

export const reportedHand = (event: object): EquipmentSlot.Mainhand | EquipmentSlot.Offhand | undefined => {
    const slot = (event as { handSlot?: unknown }).handSlot
    if (slot === "Mainhand") return EquipmentSlot.Mainhand
    if (slot === "Offhand") return EquipmentSlot.Offhand
    return undefined
}

const properties = (item: ItemStack) => JSON.stringify({
    name: item.nameTag, lore: item.getRawLore(), lock: item.lockMode, keep: item.keepOnDeath,
    damage: item.getComponent(ItemComponentTypes.Durability)?.damage,
    color: item.getComponent(ItemComponentTypes.Dyeable)?.color,
    potion: item.getComponent(ItemComponentTypes.Potion)?.potionEffectType.id,
    delivery: item.getComponent(ItemComponentTypes.Potion)?.potionDeliveryType.id,
    enchants: item.getComponent(ItemComponentTypes.Enchantable)?.getEnchantments().map(e => [e.type.id, e.level]).sort(),
    dynamic: item.getDynamicPropertyIds().sort().map(id => [id, item.getDynamicProperty(id)]),
})

// non-stackable
export const sameItem = (a?: ItemStack, b?: ItemStack): boolean => {
    if (!a || !b) return a === b
    if (a.typeId !== b.typeId || a.amount !== b.amount) return false
    if (a.isStackableWith(b)) return true
    return !a.isStackable && !b.isStackable && properties(a) === properties(b)
}

export interface HandContext {
    readonly slot: EquipmentSlot.Mainhand | EquipmentSlot.Offhand
    readonly hand: "main" | "off"
    readonly hotbar: number
    valid(): boolean
    read(): ItemStack | undefined
    write(item?: ItemStack): boolean
}

export const captureHand = (
    player: Player, item: ItemStack | undefined,
    slot: EquipmentSlot.Mainhand | EquipmentSlot.Offhand,
): HandContext | undefined => {
    if (slot === EquipmentSlot.Offhand && !RUNTIME.OFFHAND_COMPATIBILITY) return
    try {
        const equ = player.getComponent(EntityComponentTypes.Equippable)
        if (!equ || !sameItem(equ.getEquipment(slot), item)) return
        const expected = item?.clone()
        const hotbar = player.selectedSlotIndex
        const dimension = player.dimension.id
        const current = () => player.getComponent(EntityComponentTypes.Equippable)?.getEquipment(slot)
        const valid = () => {
            try {
                return player.isValid &&
                    player.dimension.id === dimension &&
                    (slot !== EquipmentSlot.Mainhand || player.selectedSlotIndex === hotbar) &&
                    sameItem(current(), expected)
            } catch { return false }
        }

        return {
            slot, hand: slot === EquipmentSlot.Mainhand ? "main" : "off", hotbar, valid,
            read: () => valid() ? current() : undefined,
            write: next => {
                if (!valid()) return false
                try { return player.getComponent(EntityComponentTypes.Equippable)!.setEquipment(slot, next?.typeId === "minecraft:air" ? undefined : next) }
                catch { return false }
            },
        }
    } catch { return undefined }
}

export const interactionHand = (event: PlayerInteractWithBlockBeforeEvent): HandContext | undefined => {
    const { player, itemStack } = event
    const reported = reportedHand(event)
    if (reported) return captureHand(player, itemStack, reported)
    if ((event as { handSlot?: unknown }).handSlot !== undefined) return
    return captureHand(player, itemStack, EquipmentSlot.Mainhand)
        ?? captureHand(player, itemStack, EquipmentSlot.Offhand)
}

type Claim = {
    tick: number, pending: boolean, cancelVanilla: boolean,
    matches(event: PlayerInteractWithBlockBeforeEvent): boolean,
}
const claims = new Map<string, Map<string, Claim>>()
const handled = new WeakSet<object>()
export const interactionKey = ({ block }: { block: PlayerInteractWithBlockBeforeEvent['block'] }) =>
    `${block.dimension.id}|${block.x}|${block.y}|${block.z}`
const deferredKey = (event: PlayerInteractWithBlockBeforeEvent, hand: HandContext) =>
    `${interactionKey(event)}|${hand.slot}|${hand.hand === 'main' ? hand.hotbar : ''}`
export const isInteractionHandled = (event: object) => handled.has(event)
export const claimInteraction = (event: PlayerInteractWithBlockBeforeEvent): boolean => {
    if (event.cancel || handled.has(event)) return false
    handled.add(event)
    return true
}
export const interaction_playerLeave = (id: string) => claims.delete(id)
export const gateClaimedInteraction = (event: PlayerInteractWithBlockBeforeEvent) => {
    if (!RUNTIME.OFFHAND_COMPATIBILITY && !interactionHand(event)) return handled.add(event)
    const playerClaims = claims.get(event.player.id)
    if (!playerClaims) return
    const hand = interactionHand(event)
    if (!hand) return
    const claim = playerClaims.get(deferredKey(event, hand))
    if (claim && (claim.pending || claim.tick === system.currentTick) && claim.matches(event)) {
        handled.add(event)
        if (claim.cancelVanilla) event.cancel = true
    }
}

export const deferInteraction = (
    event: PlayerInteractWithBlockBeforeEvent,
    callback: (hand: HandContext, current: ItemStack | undefined) => void,
    { cancelVanilla, delay = 0 }: { cancelVanilla: boolean, delay?: number },
): boolean => {
    if (event.cancel || handled.has(event)) return false
    const hand = interactionHand(event)
    if (!hand) return false
    const { player, block } = event
    const { permutation, isWaterlogged, dimension, location } = block
    const states = permutation.getAllStates()
    const valid = () => {
        if (!hand.valid()) return false
        const mode = getPlayer(player, 'gameMode')
        if (mode !== GameMode.Survival && mode !== GameMode.Creative) return false
        const level = player.playerPermissionLevel
        if (level === PlayerPermissionLevel.Custom || level === PlayerPermissionLevel.Visitor) return false
        const { location: pos } = player
        return player.dimension.id === dimension.id &&
            (pos.x - location.x) ** 2 + (pos.y - location.y) ** 2 + (pos.z - location.z) ** 2 <= 64 &&
            block.isValid && block.permutation.matches(permutation.type.id, states) && block.isWaterlogged === isWaterlogged
    }
    if (!valid()) return false
    const tick = system.currentTick
    const key = deferredKey(event, hand)
    const playerClaims = claims.get(player.id) ?? new Map<string, Claim>()
    const prior = playerClaims.get(key)

    if (prior && (prior.pending || prior.tick === tick) && prior.matches(event)) return false
    if (!claimInteraction(event)) return false
    if (cancelVanilla) event.cancel = true
    const expected = event.itemStack?.clone()
    const claim: Claim = { tick, pending: true, cancelVanilla, matches: next => valid() && sameItem(next.itemStack, expected) }
    playerClaims.set(key, claim)
    claims.set(player.id, playerClaims)
    const run = () => {
        try {
            if (claims.get(player.id)?.get(key) !== claim || !valid()) return
            callback(hand, hand.read())
        } catch (e) { if (DEBUG) console.warn(`[QoF interaction] ${e}`) }
        finally {
            claim.pending = false
            system.run(() => {
                if (playerClaims.get(key) === claim) playerClaims.delete(key)
                if (claims.get(player.id) === playerClaims && playerClaims.size === 0) claims.delete(player.id)
            })
        }
    }
    if (delay > 0) system.runTimeout(run, delay)
    else system.run(run)
    return true
}
