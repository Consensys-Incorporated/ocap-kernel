import type {
  VatOneResolution,
  VatSyscallObject,
} from '@agoric/swingset-liveslots';
import type { CapData } from '@endo/marshal';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import type {
  KRef,
  VRef,
  KernelMessage,
  EndpointMessage,
} from '../../types.ts';
import type { StoreContext } from '../types.ts';
import * as clistModule from './clist.ts';
import * as promiseModule from './promise.ts';
import * as reachableModule from './reachable.ts';
import * as accountabilityRecordsModule from './accountability-records.ts';
import * as refCountModule from './refcount.ts';
import { getTranslators } from './translators.ts';
import * as vatModule from './vat.ts';
import {
  asKRef,
  asRemoteId,
  asRRef,
  asVRef,
  asVatId,
} from '../../../test/branded.ts';

describe('getTranslators', () => {
  const mockKrefToEref = vi.fn();
  const mockErefToKref = vi.fn();
  const mockAllocateErefForKref = vi.fn();
  const mockExportFromEndpoint = vi.fn();
  const mockSetReachableFlag = vi.fn();
  const mockKernelRefExists = vi.fn();
  const mockRecordIntroduction = vi.fn();
  const mockGetKernelPromise = vi.fn();
  const mockClearPromiseDecider = vi.fn();
  const mockCtx = { recordIntroductions: true } as StoreContext;

  beforeEach(() => {
    vi.clearAllMocks();
    mockKernelRefExists.mockReturnValue(true);
    mockCtx.recordIntroductions = true;

    vi.spyOn(
      accountabilityRecordsModule,
      'getAccountabilityRecordMethods',
    ).mockReturnValue({
      recordIntroduction: mockRecordIntroduction,
    } as unknown as ReturnType<
      typeof accountabilityRecordsModule.getAccountabilityRecordMethods
    >);

    vi.spyOn(clistModule, 'getCListMethods').mockReturnValue({
      krefToEref: mockKrefToEref,
      erefToKref: mockErefToKref,
      allocateErefForKref: mockAllocateErefForKref,
    } as unknown as ReturnType<typeof clistModule.getCListMethods>);

    vi.spyOn(reachableModule, 'getReachableMethods').mockReturnValue({
      setReachableFlag: mockSetReachableFlag,
    } as unknown as ReturnType<typeof reachableModule.getReachableMethods>);

    vi.spyOn(refCountModule, 'getRefCountMethods').mockReturnValue({
      kernelRefExists: mockKernelRefExists,
    } as unknown as ReturnType<typeof refCountModule.getRefCountMethods>);

    vi.spyOn(vatModule, 'getVatMethods').mockReturnValue({
      exportFromEndpoint: mockExportFromEndpoint,
    } as unknown as ReturnType<typeof vatModule.getVatMethods>);

    vi.spyOn(promiseModule, 'getPromiseMethods').mockReturnValue({
      getKernelPromise: mockGetKernelPromise,
      clearPromiseDecider: mockClearPromiseDecider,
    } as unknown as ReturnType<typeof promiseModule.getPromiseMethods>);
  });

  describe('translateRefKtoE', () => {
    it('returns existing eref when found', () => {
      const vatId = asVatId('v1');
      const kref = asKRef('ko1');
      const expectedEref = asVRef('o+1');
      mockKrefToEref.mockReturnValue(expectedEref);
      const { translateRefKtoE } = getTranslators(mockCtx);
      const result = translateRefKtoE(vatId, kref, false);
      expect(mockKrefToEref).toHaveBeenCalledWith(vatId, kref);
      expect(result).toStrictEqual(expectedEref);
      expect(mockAllocateErefForKref).not.toHaveBeenCalled();
    });

    it('allocates new eref when not found and importIfNeeded is true', () => {
      const vatId = asVatId('v1');
      const kref = asKRef('ko1');
      const expectedEref = asVRef('o+1');
      mockKrefToEref.mockReturnValue(null);
      mockAllocateErefForKref.mockReturnValue(expectedEref);
      const { translateRefKtoE } = getTranslators(mockCtx);
      const result = translateRefKtoE(vatId, kref, true);
      expect(mockKrefToEref).toHaveBeenCalledWith(vatId, kref);
      expect(mockAllocateErefForKref).toHaveBeenCalledWith(vatId, kref);
      expect(result).toStrictEqual(expectedEref);
    });

    it('records an introduction for an object it imports', () => {
      const vatId = asVatId('v1');
      const kref = asKRef('ko1');
      mockKrefToEref.mockReturnValue(undefined);
      mockAllocateErefForKref.mockReturnValue(asVRef('o-1'));
      const { translateRefKtoE } = getTranslators(mockCtx);
      translateRefKtoE(vatId, kref, true);
      expect(mockRecordIntroduction).toHaveBeenCalledWith({
        kref,
        endpoint: vatId,
      });
    });

    it.each([
      ['a promise', asKRef('kp1'), true],
      ['an object with introduction recording off', asKRef('ko1'), false],
    ])('records no introduction for %s', (_what, kref, recording) => {
      const vatId = asVatId('v1');
      mockCtx.recordIntroductions = recording;
      mockKrefToEref.mockReturnValue(undefined);
      mockAllocateErefForKref.mockReturnValue(asVRef('o-1'));
      const { translateRefKtoE } = getTranslators(mockCtx);
      translateRefKtoE(vatId, kref, true);
      expect(mockRecordIntroduction).not.toHaveBeenCalled();
    });

    it('refuses to import a kref the kernel has deleted', () => {
      const vatId = asVatId('v1');
      const kref = asKRef('ko1');
      mockKrefToEref.mockReturnValue(null);
      mockKernelRefExists.mockReturnValue(false);
      const { translateRefKtoE } = getTranslators(mockCtx);
      expect(() => translateRefKtoE(vatId, kref, true)).toThrow(
        `cannot import deleted kref "${kref}" into "${vatId}"`,
      );
      expect(mockAllocateErefForKref).not.toHaveBeenCalled();
    });

    it('throws error when not found and importIfNeeded is false', () => {
      const vatId = asVatId('v1');
      const kref = asKRef('ko1');
      mockKrefToEref.mockReturnValue(null);
      const { translateRefKtoE } = getTranslators(mockCtx);
      expect(() => translateRefKtoE(vatId, kref, false)).toThrow(
        `unmapped kref "${kref}" endpoint="${vatId}"`,
      );
    });
  });

  describe('translateCapDataKtoE', () => {
    it('translates capdata from kernel to vat space', () => {
      const vatId = asVatId('v1');
      const kref1 = asKRef('ko1');
      const kref2 = asKRef('ko2');
      const eref1 = asVRef('o+1');
      const eref2 = asVRef('o+2');
      const capdata: CapData<KRef> = {
        body: 'test body',
        slots: [kref1, kref2],
      };
      const expectedCapData: CapData<VRef> = {
        body: 'test body',
        slots: [eref1, eref2],
      };
      mockKrefToEref.mockImplementation((_vId, kr) => {
        if (kr === kref1) {
          return eref1;
        }
        if (kr === kref2) {
          return eref2;
        }
        return null;
      });
      const { translateCapDataKtoE } = getTranslators(mockCtx);
      const result = translateCapDataKtoE(vatId, capdata);
      expect(result).toStrictEqual(expectedCapData);
      expect(mockKrefToEref).toHaveBeenCalledWith(vatId, kref1);
      expect(mockKrefToEref).toHaveBeenCalledWith(vatId, kref2);
    });
  });

  describe('translateMessageKtoE', () => {
    it('translates message from kernel to vat space', () => {
      const vatId = asVatId('v1');
      const kref = asKRef('ko1');
      const resultKref = asKRef('kp1');
      const eref = asVRef('o+1');
      const resultEref = asVRef('p-1');
      const message: KernelMessage = {
        methargs: {
          body: 'test method',
          slots: [kref],
        },
        result: resultKref,
      };
      mockKrefToEref.mockImplementation((_vId, kr) => {
        if (kr === kref) {
          return eref;
        }
        if (kr === resultKref) {
          return resultEref;
        }
        return null;
      });
      const expectedMessage: EndpointMessage = {
        methargs: {
          body: 'test method',
          slots: [eref],
        },
        result: resultEref,
      };
      const { translateMessageKtoE } = getTranslators(mockCtx);
      const result = translateMessageKtoE(vatId, message);
      expect(result).toStrictEqual(expectedMessage);
    });

    it('handles null result in message', () => {
      const vatId = asVatId('v1');
      const kref = asKRef('ko1');
      const eref = asVRef('o+1');
      const message: KernelMessage = {
        methargs: {
          body: 'test method',
          slots: [kref],
        },
        result: null,
      };
      mockKrefToEref.mockImplementation((_vId, kr) => {
        if (kr === kref) {
          return eref;
        }
        return null;
      });
      const expectedMessage: EndpointMessage = {
        methargs: {
          body: 'test method',
          slots: [eref],
        },
        result: null,
      };
      const { translateMessageKtoE } = getTranslators(mockCtx);
      const result = translateMessageKtoE(vatId, message);
      expect(result).toStrictEqual(expectedMessage);
    });
  });

  describe('translateMessageEtoK', () => {
    it.each([
      {
        result: 'another endpoint decides',
        promise: { state: 'unresolved', decider: 'v2' },
        why: 'decided by v2',
      },
      {
        result: 'nobody decides',
        promise: { state: 'unresolved' },
        why: 'decided by nobody',
      },
      {
        result: 'is settled',
        promise: { state: 'fulfilled', decider: 'r1' },
        why: 'fulfilled',
      },
    ])(
      "refuses a remote's message whose result $result",
      ({ promise, why }) => {
        mockErefToKref.mockReturnValue('kp1');
        mockGetKernelPromise.mockReturnValue(promise);

        const { translateMessageEtoK } = getTranslators(mockCtx);
        expect(() =>
          translateMessageEtoK(asRemoteId('r1'), {
            methargs: { body: 'test method', slots: [] },
            result: asRRef('rp-1'),
          }),
        ).toThrow(`r1 cannot use rp-1 as a result: it is ${why}`);
        expect(mockClearPromiseDecider).not.toHaveBeenCalled();
      },
    );

    it("takes a remote's message whose result the remote has named before", () => {
      mockErefToKref.mockReturnValue('kp1');
      mockGetKernelPromise.mockReturnValue({
        state: 'unresolved',
        decider: 'r1',
      });

      const { translateMessageEtoK } = getTranslators(mockCtx);
      expect(
        translateMessageEtoK(asRemoteId('r1'), {
          methargs: { body: 'test method', slots: [] },
          result: asRRef('rp-1'),
        }),
      ).toStrictEqual({
        methargs: { body: 'test method', slots: [] },
        result: 'kp1',
      });
    });
  });

  describe('translateSyscallVtoK', () => {
    const vatId = asVatId('v1');

    beforeEach(() => {
      mockErefToKref.mockImplementation((_vId, vr) => {
        if (vr === 'o+1') {
          return 'ko1';
        }
        if (vr === 'o+2') {
          return 'ko2';
        }
        if (vr === 'o-1') {
          return 'ko3';
        }
        if (vr === 'p-1') {
          return 'kp1';
        }
        return null;
      });
      mockExportFromEndpoint.mockImplementation((_vId, vr) => {
        return `exported-${vr}`;
      });
    });

    it('translates "send" syscall, leaving the result with no decider', () => {
      const vref = asVRef('o+1');
      const kref = asKRef('ko1');
      const vso: VatSyscallObject = [
        'send',
        vref,
        {
          methargs: {
            body: 'test method',
            slots: ['o+2'],
          },
          result: 'p+3',
        },
      ] as VatSyscallObject;
      const expectedKso: VatSyscallObject = [
        'send',
        kref,
        {
          methargs: {
            body: 'test method',
            slots: ['ko2'],
          },
          result: 'exported-p+3',
        },
      ] as VatSyscallObject;
      mockGetKernelPromise.mockReturnValue({
        state: 'unresolved',
        decider: vatId,
      });
      const { translateSyscallVtoK } = getTranslators(mockCtx);
      const result = translateSyscallVtoK(vatId, vso);
      expect(result).toStrictEqual(expectedKso);
      expect(mockClearPromiseDecider).toHaveBeenCalledWith('exported-p+3');
    });

    it('refuses a "send" whose result the vat has named before', () => {
      const vso = [
        'send',
        'o+1',
        { methargs: { body: 'test method', slots: [] }, result: 'p-1' },
      ] as VatSyscallObject;

      const { translateSyscallVtoK } = getTranslators(mockCtx);
      expect(() => translateSyscallVtoK(vatId, vso)).toThrow(
        'v1 cannot use p-1 as a result: it is not a new promise',
      );
      expect(mockClearPromiseDecider).not.toHaveBeenCalled();
    });

    it('throws TypeError when message.result in "send" syscall is not a string', () => {
      const vref = asVRef('o+1');
      const vso: VatSyscallObject = [
        'send',
        vref,
        {
          methargs: {
            body: 'test method',
            slots: ['o+2'],
          },
          result: null,
        },
      ] as VatSyscallObject;

      const { translateSyscallVtoK } = getTranslators(mockCtx);
      expect(() => translateSyscallVtoK(vatId, vso)).toThrow(
        TypeError('message result must be a string'),
      );
    });

    it('translates "subscribe" syscall', () => {
      const vref = asVRef('p-1');
      const kref = asKRef('kp1');
      const vso: VatSyscallObject = ['subscribe', vref];
      const expectedKso: VatSyscallObject = ['subscribe', kref];
      const { translateSyscallVtoK } = getTranslators(mockCtx);
      const result = translateSyscallVtoK(vatId, vso);
      expect(result).toStrictEqual(expectedKso);
    });

    it('translates "resolve" syscall', () => {
      const vresolutions: VatOneResolution[] = [
        [
          'p-1',
          false,
          { body: 'data', slots: ['o+2'] } as unknown as CapData<VRef>,
        ],
      ];
      const kresoltuions: VatOneResolution[] = [
        ['kp1', false, { body: 'data', slots: ['ko2'] }],
      ];
      const vso: VatSyscallObject = ['resolve', vresolutions];
      const expectedKso: VatSyscallObject = ['resolve', kresoltuions];
      const { translateSyscallVtoK } = getTranslators(mockCtx);
      const result = translateSyscallVtoK(vatId, vso);
      expect(result).toStrictEqual(expectedKso);
    });

    it('translates "exit" syscall', () => {
      const vcapdata: CapData<VRef> = {
        body: 'exit info',
        slots: [asVRef('o+1')],
      };
      const kcapdata: CapData<KRef> = {
        body: 'exit info',
        slots: [asKRef('ko1')],
      };
      const vso: VatSyscallObject = ['exit', true, vcapdata];
      const expectedKso: VatSyscallObject = ['exit', true, kcapdata];
      const { translateSyscallVtoK } = getTranslators(mockCtx);
      const result = translateSyscallVtoK(vatId, vso);
      expect(result).toStrictEqual(expectedKso);
    });

    it.each([
      ['dropImports', ['o-1'], ['ko3']],
      ['retireImports', ['o-1'], ['ko3']],
      ['retireExports', ['o+1', 'o+2'], ['ko1', 'ko2']],
      ['abandonExports', ['o+1', 'o+2'], ['ko1', 'ko2']],
    ])('translates "%s" syscall', (op, vrefs, krefs) => {
      const { translateSyscallVtoK } = getTranslators(mockCtx);
      expect(
        translateSyscallVtoK(vatId, [op, vrefs] as VatSyscallObject),
      ).toStrictEqual([op, krefs]);
    });

    it.each([
      ['retireImports', 'o+9', 'import'],
      ['dropImports', 'p-9', 'import'],
      ['retireExports', 'o-9', 'export'],
    ])(
      'refuses "%s" for %s, which is not an object %s',
      (op, vref, expected) => {
        const { translateSyscallVtoK } = getTranslators(mockCtx);
        expect(() =>
          translateSyscallVtoK(vatId, [op, [vref]] as VatSyscallObject),
        ).toThrow(
          `vat v1 issued ${op} for ${vref}, which is not an object ${expected}`,
        );
        expect(mockExportFromEndpoint).not.toHaveBeenCalled();
      },
    );

    it.each([
      'callNow',
      'vatstoreGet',
      'vatstoreGetNextKey',
      'vatstoreSet',
      'vatstoreDelete',
    ])('throws error for invalid syscall "%s"', (op) => {
      const vso: VatSyscallObject = [op] as unknown as VatSyscallObject;
      const { translateSyscallVtoK } = getTranslators(mockCtx);
      expect(() => translateSyscallVtoK(vatId, vso)).toThrow(
        `vat ${vatId} issued invalid syscall ${op}`,
      );
    });

    it('throws error for unknown syscall type', () => {
      const vso: VatSyscallObject = ['unknown'] as unknown as VatSyscallObject;
      const { translateSyscallVtoK } = getTranslators(mockCtx);
      expect(() => translateSyscallVtoK(vatId, vso)).toThrow(
        `vat ${vatId} issued unknown syscall unknown`,
      );
    });
  });
});
