import { expect, it } from 'vitest';
import { PdfFile } from '../src/file.js';
import { Layers } from '../src/layers.js';
import { Ref } from '../src/objects.js';
import { pdf } from './helpers/pdf.js';

function layers(config: string, membership = '') {
  return new Layers(new PdfFile(pdf({ replace: {
    1: `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] /D << ${config} >> >> >>`,
    6: '<< /Type /OCG /Usage << /View << /ViewState /OFF >> >> >>',
    7: '<< /Type /OCG >>',
    8: `<< /Type /OCMD /OCGs [6 0 R 7 0 R] ${membership} >>`,
  } })));
}

it('switches individual groups on over an off base state', () => {
  const view = layers('/BaseState /OFF /ON [7 0 R]');
  expect(view.visible(new Ref(6, 0))).toBe(false);
  expect(view.visible(new Ref(7, 0))).toBe(true);
});

it('applies the view usage rule', () => {
  const view = layers('/AS [<< /Event /View /Category [/View] /OCGs [6 0 R] >>]');
  expect(view.visible(new Ref(6, 0))).toBe(false);
});

it.each([['AllOn', false], ['AnyOn', true], ['AnyOff', true], ['AllOff', false]] as const)('evaluates %s for mixed visibility', (policy, visible) => {
  expect(layers('/OFF [6 0 R]', '/P /' + policy).visible(new Ref(8, 0))).toBe(visible);
});

it('prefers a nested visibility expression over the policy', () => {
  const view = layers('/OFF [6 0 R]', '/P /AllOff /VE [/And [/Not 6 0 R] 7 0 R]');
  expect(view.visible(new Ref(8, 0))).toBe(true);
});

it('treats a circular membership operand as unknown', () => {
  expect(layers('', '/VE [/Or 8 0 R]').visible(new Ref(8, 0))).toBe(true);
});
