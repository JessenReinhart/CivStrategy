import { describe, expect, it } from 'vitest';
import { BuildingType } from '../../types';
import {
  evaluateAmbientTownBellAction,
  evaluateCartTownBellMode,
  selectBellShelterAnchorIndex,
  type BellShelterAnchor,
} from './TownBellCivicResponseModel';

describe('TownBellCivicResponseModel', () => {
  describe('evaluateAmbientTownBellAction', () => {
    it('holds sheltered citizens indoors while the Town Bell remains active', () => {
      expect(
        evaluateAmbientTownBellAction({
          townBellActive: true,
          wasTownBellActive: true,
          isSheltered: true,
          hasLocalThreat: false,
        }),
      ).toBe('hold_shelter');
    });

    it('immediately releases sheltered citizens on All Clear when no local threat remains', () => {
      expect(
        evaluateAmbientTownBellAction({
          townBellActive: false,
          wasTownBellActive: true,
          isSheltered: true,
          hasLocalThreat: false,
        }),
      ).toBe('emerge_all_clear');
    });

    it('defers All Clear emergence when a hostile threat is still outside the shelter', () => {
      expect(
        evaluateAmbientTownBellAction({
          townBellActive: false,
          wasTownBellActive: true,
          isSheltered: true,
          hasLocalThreat: true,
        }),
      ).toBe('normal');
    });

    it('recalls unsheltered citizens to shelter whenever the Town Bell is active', () => {
      expect(
        evaluateAmbientTownBellAction({
          townBellActive: true,
          wasTownBellActive: false,
          isSheltered: false,
          hasLocalThreat: false,
        }),
      ).toBe('seek_shelter');
    });

    it('returns normal when Town Bell is inactive and was not just cleared', () => {
      expect(
        evaluateAmbientTownBellAction({
          townBellActive: false,
          wasTownBellActive: false,
          isSheltered: false,
          hasLocalThreat: false,
        }),
      ).toBe('normal');
      expect(
        evaluateAmbientTownBellAction({
          townBellActive: false,
          wasTownBellActive: false,
          isSheltered: true,
          hasLocalThreat: false,
        }),
      ).toBe('normal');
    });
  });

  describe('selectBellShelterAnchorIndex', () => {
    it('prefers the nearest friendly strong shelter over closer non-shelter buildings', () => {
      const anchors: BellShelterAnchor[] = [
        { x: 110, y: 100, owner: 0, type: BuildingType.MARKET },
        { x: 200, y: 100, owner: 0, type: BuildingType.HOUSE },
        { x: 150, y: 100, owner: 0, type: BuildingType.TOWN_CENTER },
        { x: 105, y: 100, owner: 1, type: BuildingType.TOWN_CENTER },
      ];
      expect(selectBellShelterAnchorIndex(100, 100, 0, anchors)).toBe(2);
    });

    it('falls back to the nearest friendly non-shelter building if no strong shelter exists', () => {
      const anchors: BellShelterAnchor[] = [
        { x: 105, y: 100, owner: 1, type: BuildingType.CASTLE },
        { x: 240, y: 100, owner: 0, type: BuildingType.FARM },
        { x: 160, y: 100, owner: 0, type: BuildingType.MARKET },
      ];
      expect(selectBellShelterAnchorIndex(100, 100, 0, anchors)).toBe(2);
    });

    it('returns -1 when no friendly anchors exist or coordinates are non-finite', () => {
      const anchors: BellShelterAnchor[] = [
        { x: 100, y: 100, owner: 1, type: BuildingType.TOWN_CENTER },
        { x: Number.NaN, y: 100, owner: 0, type: BuildingType.TOWN_CENTER },
      ];
      expect(selectBellShelterAnchorIndex(100, 100, 0, anchors)).toBe(-1);
      expect(selectBellShelterAnchorIndex(Number.NaN, 100, 0, [
        { x: 100, y: 100, owner: 0, type: BuildingType.TOWN_CENTER },
      ])).toBe(-1);
    });

    it('breaks exact distance ties deterministically by earliest anchor index', () => {
      const anchors: BellShelterAnchor[] = [
        { x: 150, y: 100, owner: 0, type: BuildingType.HOUSE },
        { x: 50, y: 100, owner: 0, type: BuildingType.CASTLE },
      ];
      expect(selectBellShelterAnchorIndex(100, 100, 0, anchors)).toBe(0);
    });
  });

  describe('evaluateCartTownBellMode', () => {
    it('keeps disrupted routes disrupted regardless of Town Bell or escorts', () => {
      expect(
        evaluateCartTownBellMode({
          townBellActive: true,
          escortCount: 3,
          isDisrupted: true,
        }),
      ).toBe('disrupted');
    });

    it('shelters unescorted carts in depot while Town Bell is active', () => {
      expect(
        evaluateCartTownBellMode({
          townBellActive: true,
          escortCount: 0,
          isDisrupted: false,
        }),
      ).toBe('sheltered_in_depot');
    });

    it('permits military-escorted convoys to continue rolling under Town Bell', () => {
      expect(
        evaluateCartTownBellMode({
          townBellActive: true,
          escortCount: 1,
          isDisrupted: false,
        }),
      ).toBe('escorted_transit');
    });

    it('runs normally when Town Bell is inactive', () => {
      expect(
        evaluateCartTownBellMode({
          townBellActive: false,
          escortCount: 0,
          isDisrupted: false,
        }),
      ).toBe('normal');
    });
  });
});
