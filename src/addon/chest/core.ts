import { EquipmentSlot, system, type Block, type Player, type PlayerInteractWithBlockBeforeEvent, type PlayerPlaceBlockAfterEvent } from "@minecraft/server"
import { buildCarryItem, carryData, dropCarry, findInv, forgetCarry, isCarryItem, setJump, spawnInv, startCarry } from "./carry"
import { captureHand, deferInteraction, interactionHand, reportedHand, type HandContext } from "../../core/interaction"
import { block2inv, isCopperChest, placeInv, recoverInventory, regionKey, REGION_TAG, sameChestType } from "./inventory"
import { checkPerm, debug, getEqu, getHeld, getInv, neighbour, playSound, RUNTIME } from "../../lib"
export { chest_entityDie, chest_loadCarry, chest_player, chest_playerSpawn } from "./carry"
const { CHEST_ID, PLACE_WINDOW, SOUND_PICK_UP, BARE_COPPER_CHEST } = RUNTIME.CARRIED_CHEST

const place = new Map<string, { tick: number, slot: EquipmentSlot, targets: string[] }>()
const scrap = new Map<string, { tick: number, target: string }>()
export const chest_playerLeave = (id: string) => {
    place.delete(id)
    scrap.delete(id)
    forgetCarry(id)
}

const isHoldingAxe = (player: Player, tag = 'minecraft:is_axe') =>
    getHeld(player)?.hasTag(tag) ||
    (RUNTIME.OFFHAND_COMPATIBILITY && getHeld(player, EquipmentSlot.Offhand)?.hasTag(tag))

const canPickUpBlock = (player: Player, typeId: string, axePickup: boolean) => {
    if (!['minecraft:chest', 'minecraft:trapped_chest', 'minecraft:barrel'].includes(typeId) && !isCopperChest(typeId)) return false
    if (!isCopperChest(typeId) || (axePickup && typeId === BARE_COPPER_CHEST)) return true

    return !isHoldingAxe(player)
}

const pickUp = (player: Player, block: Block, hand: HandContext, axePickup: boolean) => {
    if (!RUNTIME.OFFHAND_COMPATIBILITY && hand.slot === EquipmentSlot.Offhand) return
    const slot = hand.hotbar
    if (carryData(player) || !getInv(block)) return

    const inv = getInv(player)?.container
    if (!inv || !hand.valid() || hand.read()) return

    const blockTypeId = block.typeId
    if (!canPickUpBlock(player, blockTypeId, axePickup)) return

    const holdingEntity = spawnInv(player)
    holdingEntity.addTag(`type ${blockTypeId}`)

    if (!hand.write(buildCarryItem(blockTypeId, player))) return holdingEntity.remove()

    startCarry(player, { selectedSlotIndex: slot, blockTypeId, hand: hand.slot }, holdingEntity)
    const region = block2inv(block, holdingEntity)
    if (region !== undefined) holdingEntity.addTag(`${REGION_TAG}${region}`)

    const token = buildCarryItem(blockTypeId, player, getInv(holdingEntity)?.container)
    if (hand.slot === EquipmentSlot.Offhand) getEqu(player).setEquipment(hand.slot, token)
    else inv.setItem(slot, token)

    startCarry(player, { selectedSlotIndex: slot, blockTypeId, hand: hand.slot }, holdingEntity)
    setJump(player, false)
    playSound(player.dimension, player.location, SOUND_PICK_UP)
    block.setType("minecraft:air")

    if (!holdingEntity.isValid) dropCarry(player)
}

export const chest_playerInteractWithBlock = (data: PlayerInteractWithBlockBeforeEvent) => {
    const { player, block, itemStack } = data

    const origin = interactionHand(data)
    const stored = carryData(player)
    if (stored) {
        if (!RUNTIME.OFFHAND_COMPATIBILITY && stored.hand === EquipmentSlot.Offhand) return
        if (!origin) return
        place.delete(player.id)
        if (isCarryItem(itemStack) && origin.slot === (stored.hand ?? EquipmentSlot.Mainhand)) {
            const target = neighbour(block, data.blockFace)
            place.set(player.id, {
                tick: system.currentTick, slot: origin.slot,
                targets: [regionKey(block), ...(target ? [regionKey(target)] : [])],
            })
        }

        return
    }

    if (!player.isSneaking) return

    const blockTypeId = block.typeId
    if (
        blockTypeId !== BARE_COPPER_CHEST &&
        isCopperChest(blockTypeId) &&
        isHoldingAxe(player)
    ) return scrap.set(player.id, { tick: system.currentTick, target: regionKey(block) })

    if (!origin) return

    let axePickup = false
    let pickupHand = origin
    if (itemStack) {
        if (
            origin.slot !== EquipmentSlot.Mainhand ||
            !itemStack.hasTag('minecraft:is_axe')
        ) return

        const scrape = scrap.get(player.id)
        axePickup =
            blockTypeId === BARE_COPPER_CHEST &&
            data.isFirstEvent && !(
                scrape?.tick === system.currentTick &&
                scrape.target === regionKey(block)
            )

        if (blockTypeId !== CHEST_ID && !axePickup) return

        const offhand = captureHand(player, undefined, EquipmentSlot.Offhand)
        if (!offhand) return
        pickupHand = offhand
    }

    if (!checkPerm(player) || !getInv(player)?.container || !getInv(block)) return
    if (!canPickUpBlock(player, blockTypeId, axePickup)) return
    deferInteraction(data, () => {
        try { pickUp(player, block, pickupHand, axePickup) }
        catch (e) {
            const saved = findInv(player)
            if (saved) {
                try { recoverInventory(saved) }
                catch (e) {
                    debug(`§c[chest piwb-1] recovery retained ${saved.id}, ${e}`)
                    return
                }
            }
            dropCarry(player)
            debug(`§c[chest piwb-2] container pickup, ${e}`)
        }
    }, { cancelVanilla: true, delay: 1 })
}

export const chest_playerPlaceBlock = (event: PlayerPlaceBlockAfterEvent) => {
    const { player, block } = event
    if (!block || !getInv(block) || !carryData(player)) return
    if (!RUNTIME.OFFHAND_COMPATIBILITY && carryData(player)?.hand === EquipmentSlot.Offhand) return
    const placement = place.get(player.id)
    const usedHand = reportedHand(event)
    if (
        !placement ||
        system.currentTick - placement.tick > PLACE_WINDOW ||
        !placement.targets.includes(regionKey(block)) || (
            usedHand &&
            usedHand !== placement.slot
        )
    ) return
    place.delete(player.id)

    const heldEntity = findInv(player)
    if (!heldEntity) return system.runTimeout(() => player.sendMessage("§o§7could §nnot§7 find saved inventory..."), 1)

    const blockTypeId = heldEntity.getTags().find(t => t.startsWith("type "))?.substring(5) ?? CHEST_ID
    if (!sameChestType(block.typeId, blockTypeId)) return

    try { placeInv(heldEntity, block, blockTypeId) }
    catch (e) {
        debug(`§c[chest ppb-1] place error: ${e}`)
        try { heldEntity.teleport(player.location, { dimension: player.dimension }) }
        catch { }

        player.sendMessage("§o§7Could not fill the container; recovering remaining items nearby.")
        try { recoverInventory(heldEntity) }
        catch (e) { return debug(`§c[chest ppb-2] recovery retained ${heldEntity.id}, ${e}`) }
    }
    dropCarry(player)
}
