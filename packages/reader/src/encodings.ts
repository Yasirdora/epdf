// ISO 32000-1, Annex D. Offsets are byte values, a dash leaves a slot empty.
function encoding(start: number, names: string, base?: string[]): string[] {
  const result = base?.slice() ?? new Array<string>(256).fill('');
  names.trim().split(/\s+/).forEach((name, i) => {
    result[start + i] = name === '-' ? '' : name;
  });
  return result;
}

const latin = encoding(0x20, `
  space exclam quotedbl numbersign dollar percent ampersand quotesingle
  parenleft parenright asterisk plus comma hyphen period slash
  zero one two three four five six seven eight nine colon semicolon less equal greater question
  at A B C D E F G H I J K L M N O
  P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore
  grave a b c d e f g h i j k l m n o
  p q r s t u v w x y z braceleft bar braceright asciitilde
`);

export const StandardEncoding = encoding(0xa0, `
  - exclamdown cent sterling fraction yen florin section
  currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl
  - endash dagger daggerdbl periodcentered - paragraph bullet
  quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand - questiondown
  - grave acute circumflex tilde macron breve dotaccent dieresis - ring cedilla - hungarumlaut ogonek caron
  emdash - - - - - - - - - - - - - - -
  - AE - ordfeminine - - - - Lslash Oslash OE ordmasculine - - - -
  - ae - - - dotlessi - - lslash oslash oe germandbls - - - -
`, latin);
StandardEncoding[39] = 'quoteright';
StandardEncoding[96] = 'quoteleft';

export const MacRomanEncoding = encoding(0x80, `
  Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute
  agrave acircumflex adieresis atilde aring ccedilla eacute egrave
  ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute
  ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis
  dagger degree cent sterling section bullet paragraph germandbls
  registered copyright trademark acute dieresis - AE Oslash
  - plusminus - - yen mu - - - - - ordfeminine ordmasculine - ae oslash
  questiondown exclamdown logicalnot - florin - - guillemotleft
  guillemotright ellipsis space Agrave Atilde Otilde OE oe
  endash emdash quotedblleft quotedblright quoteleft quoteright divide -
  ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl
  daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute
  Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex
  - Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde
  macron breve dotaccent ring cedilla hungarumlaut ogonek caron
`, latin);

// D.2 notes 3, 5 and 6 include the filler bullets, soft hyphen and second space.
export const WinAnsiEncoding = encoding(0x80, `
  Euro bullet quotesinglbase florin quotedblbase ellipsis dagger daggerdbl
  circumflex perthousand Scaron guilsinglleft OE bullet Zcaron bullet
  bullet quoteleft quoteright quotedblleft quotedblright bullet endash emdash
  tilde trademark scaron guilsinglright oe bullet zcaron Ydieresis
  space exclamdown cent sterling currency yen brokenbar section
  dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron
  degree plusminus twosuperior threesuperior acute mu paragraph periodcentered
  cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown
  Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla
  Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis
  Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply
  Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls
  agrave aacute acircumflex atilde adieresis aring ae ccedilla
  egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis
  eth ntilde ograve oacute ocircumflex otilde odieresis divide
  oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis
`, latin);
WinAnsiEncoding[127] = 'bullet';

export const MacExpertEncoding = encoding(0x20, `
  space exclamsmall Hungarumlautsmall centoldstyle dollaroldstyle dollarsuperior ampersandsmall Acutesmall
  parenleftsuperior parenrightsuperior twodotenleader onedotenleader comma hyphen period fraction
  zerooldstyle oneoldstyle twooldstyle threeoldstyle fouroldstyle fiveoldstyle sixoldstyle sevenoldstyle
  eightoldstyle nineoldstyle colon semicolon - threequartersemdash - questionsmall
  - - - - Ethsmall - - onequarter
  onehalf threequarters oneeighth threeeighths fiveeighths seveneighths onethird twothirds
  - - - - - - ff fi fl ffi ffl parenleftinferior - parenrightinferior Circumflexsmall hypheninferior
  Gravesmall Asmall Bsmall Csmall Dsmall Esmall Fsmall Gsmall
  Hsmall Ismall Jsmall Ksmall Lsmall Msmall Nsmall Osmall
  Psmall Qsmall Rsmall Ssmall Tsmall Usmall Vsmall Wsmall
  Xsmall Ysmall Zsmall colonmonetary onefitted rupiah Tildesmall -
  - asuperior centsuperior - - - - Aacutesmall
  Agravesmall Acircumflexsmall Adieresissmall Atildesmall Aringsmall Ccedillasmall Eacutesmall Egravesmall
  Ecircumflexsmall Edieresissmall Iacutesmall Igravesmall Icircumflexsmall Idieresissmall Ntildesmall Oacutesmall
  Ogravesmall Ocircumflexsmall Odieresissmall Otildesmall Uacutesmall Ugravesmall Ucircumflexsmall Udieresissmall
  - eightsuperior fourinferior threeinferior sixinferior eightinferior seveninferior Scaronsmall
  - centinferior twoinferior - Dieresissmall - Caronsmall osuperior
  fiveinferior - commainferior periodinferior Yacutesmall - dollarinferior -
  - Thornsmall - nineinferior zeroinferior Zcaronsmall AEsmall Oslashsmall
  questiondownsmall oneinferior Lslashsmall - - - - - - Cedillasmall - - - - - OEsmall
  figuredash hyphensuperior - - - - exclamdownsmall -
  Ydieresissmall - onesuperior twosuperior threesuperior foursuperior fivesuperior sixsuperior
  sevensuperior ninesuperior zerosuperior - esuperior rsuperior tsuperior -
  - isuperior ssuperior dsuperior - - - -
  - lsuperior Ogoneksmall Brevesmall Macronsmall bsuperior nsuperior msuperior
  commasuperior periodsuperior Dotaccentsmall Ringsmall - - - -
`);

export const SymbolEncoding = encoding(0x20, `
  space exclam universal numbersign existential percent ampersand suchthat
  parenleft parenright asteriskmath plus comma minus period slash
  zero one two three four five six seven eight nine colon semicolon less equal greater question
  congruent Alpha Beta Chi Delta Epsilon Phi Gamma Eta Iota theta1 Kappa Lambda Mu Nu Omicron
  Pi Theta Rho Sigma Tau Upsilon sigma1 Omega
  Xi Psi Zeta bracketleft therefore bracketright perpendicular underscore
  radicalex alpha beta chi delta epsilon phi gamma eta iota phi1 kappa lambda mu nu omicron
  pi theta rho sigma tau upsilon omega1 omega xi psi zeta braceleft bar braceright similar -
  - - - - - - - - - - - - - - - -
  - - - - - - - - - - - - - - - -
  Euro Upsilon1 minute lessequal fraction infinity florin club
  diamond heart spade arrowboth arrowleft arrowup arrowright arrowdown
  degree plusminus second greaterequal multiply proportional partialdiff bullet
  divide notequal equivalence approxequal ellipsis arrowvertex arrowhorizex carriagereturn
  aleph Ifraktur Rfraktur weierstrass circlemultiply circleplus emptyset intersection
  union propersuperset reflexsuperset notsubset propersubset reflexsubset element notelement
  angle gradient registerserif copyrightserif trademarkserif product radical dotmath
  logicalnot logicaland logicalor arrowdblboth arrowdblleft arrowdblup arrowdblright arrowdbldown
  lozenge angleleft registersans copyrightsans trademarksans summation parenlefttp parenleftex
  parenleftbt bracketlefttp bracketleftex bracketleftbt bracelefttp braceleftmid braceleftbt braceex
  - angleright integral integraltp integralex integralbt parenrighttp parenrightex
  parenrightbt bracketrighttp bracketrightex bracketrightbt bracerighttp bracerightmid bracerightbt -
`);

// D.6 leaves 0x80–0x8d vacant. The corresponding ornament names still have Unicode mappings.
export const ZapfDingbatsEncoding = encoding(0x20, `
  space a1 a2 a202 a3 a4 a5 a119 a118 a117 a11 a12 a13 a14 a15 a16
  a105 a17 a18 a19 a20 a21 a22 a23 a24 a25 a26 a27 a28 a6 a7 a8
  a9 a10 a29 a30 a31 a32 a33 a34 a35 a36 a37 a38 a39 a40 a41 a42
  a43 a44 a45 a46 a47 a48 a49 a50 a51 a52 a53 a54 a55 a56 a57 a58
  a59 a60 a61 a62 a63 a64 a65 a66 a67 a68 a69 a70 a71 a72 a73 a74
  a203 a75 a204 a76 a77 a78 a79 a81 a82 a83 a84 a97 a98 a99 a100 -
  - - - - - - - - - - - - - - - -
  - - - - - - - - - - - - - - - -
  - a101 a102 a103 a104 a106 a107 a108 a112 a111 a110 a109 a120 a121 a122 a123
  a124 a125 a126 a127 a128 a129 a130 a131 a132 a133 a134 a135 a136 a137 a138 a139
  a140 a141 a142 a143 a144 a145 a146 a147 a148 a149 a150 a151 a152 a153 a154 a155
  a156 a157 a158 a159 a160 a161 a163 a164 a196 a165 a192 a166 a167 a168 a169 a170
  a171 a172 a173 a162 a174 a175 a176 a177 a178 a179 a193 a180 a199 a181 a200 a182
  - a201 a183 a184 a197 a185 a194 a198 a186 a195 a187 a188 a189 a190 a191 -
`);

const codes = new Map<string, number>();
const preferred = new Map<number, string>();

function register(name: string, code: number): void {
  codes.set(name, code);
  if (!preferred.has(code)) preferred.set(code, name);
}

// Adobe Glyph List, §§4–6. Each row starts at a Unicode value, then advances by one.
// Register AGLFN first so aliases never displace the recommended reverse mapping.
function names(rows: string): void {
  for (const row of rows.trim().split('\n')) {
    const [start, ...glyphs] = row.trim().split(/\s+/);
    let code = parseInt(start!, 16);
    for (const glyph of glyphs) register(glyph, code++);
  }
}

for (let i = 32; i <= 126; i++) register(latin[i]!, i);
names(`
  00A1 exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine
  00AB guillemotleft logicalnot
  00AE registered macron degree plusminus
  00B4 acute mu paragraph periodcentered cedilla
  00BA ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute
  00C2 Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute
  00CE Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash
  00D9 Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde
  00E4 adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex
  00EF idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute
  00FB ucircumflex udieresis yacute thorn ydieresis Amacron amacron Abreve abreve Aogonek aogonek Cacute
  0107 cacute Ccircumflex ccircumflex Cdotaccent cdotaccent Ccaron ccaron Dcaron dcaron Dcroat dcroat
  0112 Emacron emacron Ebreve ebreve Edotaccent edotaccent Eogonek eogonek Ecaron ecaron Gcircumflex
  011D gcircumflex Gbreve gbreve Gdotaccent gdotaccent
  0124 Hcircumflex hcircumflex Hbar hbar Itilde itilde Imacron imacron Ibreve ibreve Iogonek iogonek
  0130 Idotaccent dotlessi IJ ij Jcircumflex jcircumflex
  0138 kgreenlandic Lacute lacute
  013D Lcaron lcaron Ldot ldot Lslash lslash Nacute nacute
  0147 Ncaron ncaron napostrophe Eng eng Omacron omacron Obreve obreve Ohungarumlaut ohungarumlaut OE oe
  0154 Racute racute
  0158 Rcaron rcaron Sacute sacute Scircumflex scircumflex Scedilla scedilla Scaron scaron
  0164 Tcaron tcaron Tbar tbar Utilde utilde Umacron umacron Ubreve ubreve Uring uring Uhungarumlaut
  0171 uhungarumlaut Uogonek uogonek Wcircumflex wcircumflex Ycircumflex ycircumflex Ydieresis Zacute
  017A zacute Zdotaccent zdotaccent Zcaron zcaron longs
  0192 florin
  01A0 Ohorn ohorn
  01AF Uhorn uhorn
  01E6 Gcaron gcaron
  01FA Aringacute aringacute AEacute aeacute Oslashacute oslashacute
  02C6 circumflex caron
  02D8 breve dotaccent ring ogonek tilde hungarumlaut
  0300 gravecomb acutecomb
  0303 tildecomb
  0309 hookabovecomb
  0323 dotbelowcomb
  0384 tonos dieresistonos Alphatonos anoteleia Epsilontonos Etatonos Iotatonos
  038C Omicrontonos
  038E Upsilontonos Omegatonos iotadieresistonos Alpha Beta Gamma
  0395 Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho
  03A3 Sigma Tau Upsilon Phi Chi Psi
  03AA Iotadieresis Upsilondieresis alphatonos epsilontonos etatonos iotatonos upsilondieresistonos
  03B1 alpha beta gamma delta epsilon zeta eta theta iota kappa lambda
  03BD nu xi omicron pi rho sigma1 sigma tau upsilon phi chi psi omega iotadieresis upsilondieresis
  03CC omicrontonos upsilontonos omegatonos
  03D1 theta1 Upsilon1
  03D5 phi1 omega1
  1E80 Wgrave wgrave Wacute wacute Wdieresis wdieresis
  1EF2 Ygrave ygrave
  2012 figuredash endash emdash
  2017 underscoredbl quoteleft quoteright quotesinglbase quotereversed quotedblleft quotedblright
  201E quotedblbase
  2020 dagger daggerdbl bullet
  2024 onedotenleader twodotenleader ellipsis
  2030 perthousand
  2032 minute second
  2039 guilsinglleft guilsinglright
  203C exclamdbl
  2044 fraction
  20A1 colonmonetary
  20A3 franc lira
  20A7 peseta
  20AB dong Euro
  2111 Ifraktur
  2118 weierstrass
  211C Rfraktur
  211E prescription
  2122 trademark
  2126 Omega
  212E estimated
  2135 aleph
  2153 onethird twothirds
  215B oneeighth threeeighths fiveeighths seveneighths
  2190 arrowleft arrowup arrowright arrowdown arrowboth arrowupdn
  21A8 arrowupdnbse
  21B5 carriagereturn
  21D0 arrowdblleft arrowdblup arrowdblright arrowdbldown arrowdblboth
  2200 universal
  2202 partialdiff existential
  2205 emptyset Delta gradient element notelement
  220B suchthat
  220F product
  2211 summation minus
  2217 asteriskmath
  221A radical
  221D proportional infinity orthogonal angle
  2227 logicaland logicalor intersection union integral
  2234 therefore
  223C similar
  2245 congruent
  2248 approxequal
  2260 notequal equivalence
  2264 lessequal greaterequal
  2282 propersubset propersuperset notsubset
  2286 reflexsubset reflexsuperset
  2295 circleplus
  2297 circlemultiply
  22A5 perpendicular
  22C5 dotmath
  2302 house
  2310 revlogicalnot
  2320 integraltp integralbt
  2329 angleleft angleright
  2500 SF100000
  2502 SF110000
  250C SF010000
  2510 SF030000
  2514 SF020000
  2518 SF040000
  251C SF080000
  2524 SF090000
  252C SF060000
  2534 SF070000
  253C SF050000
  2550 SF430000 SF240000 SF510000 SF520000 SF390000 SF220000 SF210000 SF250000 SF500000 SF490000
  255A SF380000 SF280000 SF270000 SF260000 SF360000 SF370000 SF420000 SF190000 SF200000 SF230000
  2564 SF470000 SF480000 SF410000 SF450000 SF460000 SF400000 SF540000 SF530000 SF440000
  2580 upblock
  2584 dnblock
  2588 block
  258C lfblock
  2590 rtblock ltshade shade dkshade
  25A0 filledbox H22073
  25AA H18543 H18551 filledrect
  25B2 triagup
  25BA triagrt
  25BC triagdn
  25C4 triaglf
  25CA lozenge circle
  25CF H18533
  25D8 invbullet invcircle
  25E6 openbullet
  263A smileface invsmileface sun
  2640 female
  2642 male
  2660 spade
  2663 club
  2665 heart diamond
  266A musicalnote musicalnotedbl
`);

function afii(first: number, code: number, count = 1): void {
  for (let i = 0; i < count; i++) register('afii' + (first + i), code + i);
}

register('afii00208', 0x2015);
register('afii08941', 0x20a4);
afii(299, 0x200e, 2);
afii(301, 0x200d);
afii(10017, 0x410, 6);
afii(10023, 0x401);
afii(10024, 0x416, 26);
afii(10050, 0x490);
afii(10051, 0x402, 11);
afii(10062, 0x40e);
afii(10063, 0xf6c4, 2);
afii(10065, 0x430, 6);
afii(10071, 0x451);
afii(10072, 0x436, 26);
afii(10098, 0x491);
afii(10099, 0x452, 11);
afii(10110, 0x45e);
afii(10145, 0x40f);
afii(10146, 0x462);
afii(10147, 0x472);
afii(10148, 0x474);
afii(10192, 0xf6c6);
afii(10193, 0x45f);
afii(10194, 0x463);
afii(10195, 0x473);
afii(10196, 0x475);
afii(10831, 0xf6c7, 2);
afii(10846, 0x4d9);
afii(57381, 0x66a);
afii(57388, 0x60c);
afii(57392, 0x660, 10);
afii(57403, 0x61b);
afii(57407, 0x61f);
afii(57409, 0x621, 26);
afii(57440, 0x640, 7);
afii(57448, 0x648, 11);
afii(57470, 0x647);
afii(57505, 0x6a4);
afii(57506, 0x67e);
afii(57507, 0x686);
afii(57508, 0x698);
afii(57509, 0x6af);
afii(57511, 0x679);
afii(57512, 0x688);
afii(57513, 0x691);
afii(57514, 0x6ba);
afii(57519, 0x6d2);
afii(57534, 0x6d5);
afii(57636, 0x20aa);
afii(57645, 0x5be);
afii(57658, 0x5c3);
afii(57664, 0x5d0, 27);
afii(57694, 0xfb2a, 2);
afii(57700, 0xfb4b);
afii(57705, 0xfb1f);
afii(57716, 0x5f0, 3);
afii(57723, 0xfb35);
afii(57793, 0x5b4, 3);
afii(57796, 0x5bb);
afii(57797, 0x5b8);
afii(57798, 0x5b7);
afii(57799, 0x5b0);
afii(57800, 0x5b2);
afii(57801, 0x5b1);
afii(57802, 0x5b3);
afii(57803, 0x5c2);
afii(57804, 0x5c1);
afii(57806, 0x5b9);
afii(57807, 0x5bc);
afii(57839, 0x5bd);
afii(57841, 0x5bf, 2);
afii(57929, 0x2bc);
afii(61248, 0x2105);
afii(61289, 0x2113);
afii(61352, 0x2116);
afii(61573, 0x202c, 3);
afii(61664, 0x200c);
afii(63167, 0x66d);
afii(64937, 0x2bd);

// Additional Latin, Greek, Cyrillic, typographic and mathematical names from AGL.
names(`
  00A0 nbspace
  00A0 nonbreakingspace
  00AD sfthyphen
  00AD softhyphen
  00AF overscore
  00B2 twosuperior threesuperior
  00B5 mu1
  00B7 middot
  00B9 onesuperior
  010A Cdot cdot
  0110 Dslash dmacron
  0116 Edot edot
  0120 Gdot gdot Gcedilla
  0122 Gcommaaccent gcedilla
  0123 gcommaaccent
  0130 Idot
  0136 Kcedilla
  0136 Kcommaaccent kcedilla
  0137 kcommaaccent
  013B Lcedilla
  013B Lcommaaccent lcedilla
  013C lcommaaccent
  013F Ldotaccent ldotaccent
  0145 Ncedilla
  0145 Ncommaaccent ncedilla
  0146 ncommaaccent
  0149 quoterightn
  0150 Odblacute odblacute
  0156 Rcedilla
  0156 Rcommaaccent rcedilla
  0157 rcommaaccent
  0162 Tcedilla
  0162 Tcommaaccent tcedilla
  0163 tcommaaccent
  0170 Udblacute udblacute
  017B Zdot zdot
  017F slong bstroke Bhook Btopbar btopbar Tonesix tonesix Oopen Chook chook Dafrican Dhook Dtopbar
  018C dtopbar deltaturned Ereversed Schwa Eopen Fhook
  0193 Ghook Gammaafrican hv Iotaafrican Istroke Khook khook lbar lambdastroke Mturned Nhookleft
  019E nlegrightlong Ocenteredtilde
  01A2 Oi oi Phook phook yr Tonetwo tonetwo Esh eshreversedloop tpalatalhook Thook thook Tretroflexhook
  01B1 Upsilonafrican Vhook Yhook yhook Zstroke zstroke Ezh Ezhreversed ezhreversed ezhtail twostroke
  01BC Tonefive tonefive glottalinvertedstroke wynn clickdental clicklateral clickalveolar
  01C3 clickretroflex DZcaron Dzcaron dzcaron LJ Lj lj NJ Nj nj Acaron acaron Icaron icaron Ocaron
  01D2 ocaron Ucaron ucaron Udieresismacron udieresismacron Udieresisacute udieresisacute Udieresiscaron
  01DA udieresiscaron Udieresisgrave udieresisgrave eturned Adieresismacron adieresismacron Adotmacron
  01E1 adotmacron AEmacron aemacron Gstroke gstroke
  01E8 Kcaron kcaron Oogonek oogonek Oogonekmacron oogonekmacron Ezhcaron ezhcaron jcaron DZ Dz dz
  01F4 Gacute gacute
  01FE Ostrokeacute ostrokeacute Adblgrave adblgrave Ainvertedbreve ainvertedbreve Edblgrave edblgrave
  0206 Einvertedbreve einvertedbreve Idblgrave idblgrave Iinvertedbreve iinvertedbreve Odblgrave
  020D odblgrave Oinvertedbreve oinvertedbreve Rdblgrave rdblgrave Rinvertedbreve rinvertedbreve
  0214 Udblgrave udblgrave Uinvertedbreve uinvertedbreve Scommaaccent scommaaccent
  0374 numeralsigngreek numeralsignlowergreek
  037A ypogegrammeni
  037E questiongreek
  0385 dialytikatonos
  0394 Deltagreek
  03A9 Omegagreek
  03BC mugreek
  03C2 sigmafinal
  03D0 betasymbolgreek thetasymbolgreek Upsilonhooksymbol Upsilonacutehooksymbolgreek
  03D4 Upsilondieresishooksymbolgreek phisymbolgreek pisymbolgreek
  03DA Stigmagreek
  03DC Digammagreek
  03DE Koppagreek
  03E0 Sampigreek
  03E2 Sheicoptic sheicoptic Feicoptic feicoptic Kheicoptic kheicoptic Horicoptic horicoptic
  03EA Gangiacoptic gangiacoptic Shimacoptic shimacoptic Deicoptic deicoptic kappasymbolgreek
  03F1 rhosymbolgreek sigmalunatesymbolgreek yotgreek
  0401 Iocyrillic Djecyrillic Gjecyrillic Ecyrillic Dzecyrillic Icyrillic Yicyrillic Jecyrillic
  0409 Ljecyrillic Njecyrillic Tshecyrillic Kjecyrillic
  040E Ushortcyrillic Dzhecyrillic Acyrillic Becyrillic Vecyrillic Gecyrillic Decyrillic Iecyrillic
  0416 Zhecyrillic Zecyrillic Iicyrillic Iishortcyrillic Kacyrillic Elcyrillic Emcyrillic Encyrillic
  041E Ocyrillic Pecyrillic Ercyrillic Escyrillic Tecyrillic Ucyrillic Efcyrillic Khacyrillic
  0426 Tsecyrillic Checyrillic Shacyrillic Shchacyrillic Hardsigncyrillic Yericyrillic Softsigncyrillic
  042D Ereversedcyrillic IUcyrillic IAcyrillic acyrillic becyrillic vecyrillic gecyrillic decyrillic
  0435 iecyrillic zhecyrillic zecyrillic iicyrillic iishortcyrillic kacyrillic elcyrillic emcyrillic
  043D encyrillic ocyrillic pecyrillic ercyrillic escyrillic tecyrillic ucyrillic efcyrillic khacyrillic
  0446 tsecyrillic checyrillic shacyrillic shchacyrillic hardsigncyrillic yericyrillic softsigncyrillic
  044D ereversedcyrillic iucyrillic iacyrillic
  0451 iocyrillic djecyrillic gjecyrillic ecyrillic dzecyrillic icyrillic yicyrillic jecyrillic
  0459 ljecyrillic njecyrillic tshecyrillic kjecyrillic
  045E ushortcyrillic dzhecyrillic Omegacyrillic omegacyrillic Yatcyrillic yatcyrillic Eiotifiedcyrillic
  0465 eiotifiedcyrillic Yuslittlecyrillic yuslittlecyrillic Yuslittleiotifiedcyrillic
  0469 yuslittleiotifiedcyrillic Yusbigcyrillic yusbigcyrillic Yusbigiotifiedcyrillic
  046D yusbigiotifiedcyrillic Ksicyrillic ksicyrillic Psicyrillic psicyrillic Fitacyrillic fitacyrillic
  0474 Izhitsacyrillic izhitsacyrillic Izhitsadblgravecyrillic izhitsadblgravecyrillic Ukcyrillic
  0479 ukcyrillic Omegaroundcyrillic omegaroundcyrillic Omegatitlocyrillic omegatitlocyrillic Otcyrillic
  047F otcyrillic Koppacyrillic koppacyrillic thousandcyrillic titlocyrilliccmb
  0484 palatalizationcyrilliccmb dasiapneumatacyrilliccmb psilipneumatacyrilliccmb
  0490 Gheupturncyrillic gheupturncyrillic Ghestrokecyrillic ghestrokecyrillic Ghemiddlehookcyrillic
  0495 ghemiddlehookcyrillic Zhedescendercyrillic zhedescendercyrillic Zedescendercyrillic
  0499 zedescendercyrillic Kadescendercyrillic kadescendercyrillic Kaverticalstrokecyrillic
  049D kaverticalstrokecyrillic Kastrokecyrillic kastrokecyrillic Kabashkircyrillic kabashkircyrillic
  04A2 Endescendercyrillic endescendercyrillic Enghecyrillic enghecyrillic Pemiddlehookcyrillic
  04A7 pemiddlehookcyrillic Haabkhasiancyrillic haabkhasiancyrillic Esdescendercyrillic
  04AB esdescendercyrillic Tedescendercyrillic tedescendercyrillic Ustraightcyrillic ustraightcyrillic
  04B0 Ustraightstrokecyrillic ustraightstrokecyrillic Hadescendercyrillic hadescendercyrillic
  04B4 Tetsecyrillic tetsecyrillic Chedescendercyrillic chedescendercyrillic Cheverticalstrokecyrillic
  04B9 cheverticalstrokecyrillic Shhacyrillic shhacyrillic Cheabkhasiancyrillic cheabkhasiancyrillic
  04BE Chedescenderabkhasiancyrillic chedescenderabkhasiancyrillic palochkacyrillic Zhebrevecyrillic
  04C2 zhebrevecyrillic Kahookcyrillic kahookcyrillic
  04C7 Enhookcyrillic enhookcyrillic
  04CB Chekhakassiancyrillic chekhakassiancyrillic
  04D0 Abrevecyrillic abrevecyrillic Adieresiscyrillic adieresiscyrillic Aiecyrillic aiecyrillic
  04D6 Iebrevecyrillic iebrevecyrillic Schwacyrillic schwacyrillic Schwadieresiscyrillic
  04DB schwadieresiscyrillic Zhedieresiscyrillic zhedieresiscyrillic Zedieresiscyrillic
  04DF zedieresiscyrillic Dzeabkhasiancyrillic dzeabkhasiancyrillic Imacroncyrillic imacroncyrillic
  04E4 Idieresiscyrillic idieresiscyrillic Odieresiscyrillic odieresiscyrillic Obarredcyrillic
  04E9 obarredcyrillic Obarreddieresiscyrillic obarreddieresiscyrillic
  04EE Umacroncyrillic umacroncyrillic Udieresiscyrillic udieresiscyrillic Uhungarumlautcyrillic
  04F3 uhungarumlautcyrillic Chedieresiscyrillic chedieresiscyrillic
  04F8 Yerudieresiscyrillic yerudieresiscyrillic
  1E00 Aringbelow aringbelow Bdotaccent bdotaccent Bdotbelow bdotbelow Blinebelow blinebelow
  1E08 Ccedillaacute ccedillaacute Ddotaccent ddotaccent Ddotbelow ddotbelow Dlinebelow dlinebelow
  1E10 Dcedilla dcedilla Dcircumflexbelow dcircumflexbelow Emacrongrave emacrongrave Emacronacute
  1E17 emacronacute Ecircumflexbelow ecircumflexbelow Etildebelow etildebelow Ecedillabreve
  1E1D ecedillabreve Fdotaccent fdotaccent Gmacron gmacron Hdotaccent hdotaccent Hdotbelow hdotbelow
  1E26 Hdieresis hdieresis Hcedilla hcedilla Hbrevebelow hbrevebelow Itildebelow itildebelow
  1E2E Idieresisacute idieresisacute Kacute kacute Kdotbelow kdotbelow Klinebelow klinebelow Ldotbelow
  1E37 ldotbelow Ldotbelowmacron ldotbelowmacron Llinebelow llinebelow Lcircumflexbelow lcircumflexbelow
  1E3E Macute macute Mdotaccent mdotaccent Mdotbelow mdotbelow Ndotaccent ndotaccent Ndotbelow ndotbelow
  1E48 Nlinebelow nlinebelow Ncircumflexbelow ncircumflexbelow Otildeacute otildeacute Otildedieresis
  1E4F otildedieresis Omacrongrave omacrongrave Omacronacute omacronacute Pacute pacute Pdotaccent
  1E57 pdotaccent Rdotaccent rdotaccent Rdotbelow rdotbelow Rdotbelowmacron rdotbelowmacron Rlinebelow
  1E5F rlinebelow Sdotaccent sdotaccent Sdotbelow sdotbelow Sacutedotaccent sacutedotaccent
  1E66 Scarondotaccent scarondotaccent Sdotbelowdotaccent sdotbelowdotaccent Tdotaccent tdotaccent
  1E6C Tdotbelow tdotbelow Tlinebelow tlinebelow Tcircumflexbelow tcircumflexbelow Udieresisbelow
  1E73 udieresisbelow Utildebelow utildebelow Ucircumflexbelow ucircumflexbelow Utildeacute utildeacute
  1E7A Umacrondieresis umacrondieresis Vtilde vtilde Vdotbelow vdotbelow
  1E86 Wdotaccent wdotaccent Wdotbelow wdotbelow Xdotaccent xdotaccent Xdieresis xdieresis Ydotaccent
  1E8F ydotaccent Zcircumflex zcircumflex Zdotbelow zdotbelow Zlinebelow zlinebelow hlinebelow tdieresis
  1E98 wring yring arighthalfring slongdotaccent
  1EA0 Adotbelow adotbelow Ahookabove ahookabove Acircumflexacute acircumflexacute Acircumflexgrave
  1EA7 acircumflexgrave Acircumflexhookabove acircumflexhookabove Acircumflextilde acircumflextilde
  1EAC Acircumflexdotbelow acircumflexdotbelow Abreveacute abreveacute Abrevegrave abrevegrave
  1EB2 Abrevehookabove abrevehookabove Abrevetilde abrevetilde Abrevedotbelow abrevedotbelow Edotbelow
  1EB9 edotbelow Ehookabove ehookabove Etilde etilde Ecircumflexacute ecircumflexacute Ecircumflexgrave
  1EC1 ecircumflexgrave Ecircumflexhookabove ecircumflexhookabove Ecircumflextilde ecircumflextilde
  1EC6 Ecircumflexdotbelow ecircumflexdotbelow Ihookabove ihookabove Idotbelow idotbelow Odotbelow
  1ECD odotbelow Ohookabove ohookabove Ocircumflexacute ocircumflexacute Ocircumflexgrave
  1ED3 ocircumflexgrave Ocircumflexhookabove ocircumflexhookabove Ocircumflextilde ocircumflextilde
  1ED8 Ocircumflexdotbelow ocircumflexdotbelow Ohornacute ohornacute Ohorngrave ohorngrave
  1EDE Ohornhookabove ohornhookabove Ohorntilde ohorntilde Ohorndotbelow ohorndotbelow Udotbelow
  1EE5 udotbelow Uhookabove uhookabove Uhornacute uhornacute Uhorngrave uhorngrave Uhornhookabove
  1EED uhornhookabove Uhorntilde uhorntilde Uhorndotbelow uhorndotbelow
  1EF4 Ydotbelow ydotbelow Yhookabove yhookabove Ytilde ytilde
  2002 enspace
  200B zerowidthspace zerowidthnonjoiner
  2010 hyphentwo
  2015 horizontalbar dblverticalbar dbllowline
  201B quoteleftreversed
  2025 twodotleader
  2035 primereversed
  203B referencemark
  203E overline
  2042 asterism
  2070 zerosuperior
  2074 foursuperior fivesuperior sixsuperior sevensuperior eightsuperior ninesuperior plussuperior
  207C equalsuperior parenleftsuperior parenrightsuperior nsuperior zeroinferior oneinferior twoinferior
  2083 threeinferior fourinferior fiveinferior sixinferior seveninferior eightinferior nineinferior
  208D parenleftinferior parenrightinferior
  20A1 colonsign cruzeiro
  20A9 won newsheqelsign
  20AA sheqel
  20AA sheqelhebrew
  20AC euro
  2103 centigrade
  2105 careof
  2109 fahrenheit
  2113 lsquare
  2116 numero
  2121 telephone
  2126 Ohm
  212B angstrom
  2160 Oneroman Tworoman Threeroman Fourroman Fiveroman Sixroman Sevenroman Eightroman Nineroman
  2169 Tenroman Elevenroman Twelveroman
  2170 oneroman tworoman threeroman fourroman fiveroman sixroman sevenroman eightroman nineroman
  2179 tenroman elevenroman twelveroman
  2196 arrowupleft arrowupright arrowdownright arrowdownleft
  21A8 arrowupdownbase
  21BC harpoonleftbarbup
  21C0 harpoonrightbarbup
  21C4 arrowrightoverleft arrowupleftofdown arrowleftoverright
  21CD arrowleftdblstroke
  21CF arrowrightdblstroke arrowleftdbl
  21D2 dblarrowright
  21D4 dblarrowleft
  21DE pageup pagedown arrowdashleft arrowdashup arrowdashright arrowdashdown arrowtableft arrowtabright
  21E6 arrowleftwhite arrowupwhite arrowrightwhite arrowdownwhite capslock
  2200 forall
  2203 thereexists
  2206 increment nabla
  2209 notelementof
  220C notcontains
  2213 minusplus
  2215 divisionslash
  2219 bulletoperator
  221F rightangle
  2223 divides
  2225 parallel notparallel
  222C dblintegral
  222E contourintegral
  2235 because ratio proportion
  223C tildeoperator reversedtilde
  2243 asymptoticallyequal
  2245 approximatelyequal
  224C allequal
  2250 approaches geometricallyequal approxequalorimage imageorapproximatelyequal
  2262 notidentical
  2266 lessoverequal greateroverequal
  226A muchless muchgreater
  226E notless notgreater notlessnorequal notgreaternorequal lessorequivalent greaterorequivalent
  2276 lessorgreater greaterorless
  2279 notgreaternorless precedes succeeds
  2280 notprecedes notsucceeds subset superset
  2285 notsuperset subsetorequal supersetorequal
  228A subsetnotequal supersetnotequal
  2295 pluscircle minuscircle timescircle
  2299 circleot
  22A3 tackleft tackdown
  22BF righttriangle
  22CE curlyor curlyand
  22DA lessequalorgreater greaterequalorless
  22EE ellipsisvertical
  F6D9 copyrightserif registerserif trademarkserif onefitted rupiah threequartersemdash centinferior
  F6E0 centsuperior commainferior commasuperior dollarinferior dollarsuperior hypheninferior
  F6E6 hyphensuperior periodinferior periodsuperior asuperior bsuperior dsuperior esuperior isuperior
  F6EE lsuperior msuperior osuperior rsuperior ssuperior tsuperior Brevesmall Caronsmall Circumflexsmall
  F6F7 Dotaccentsmall Hungarumlautsmall Lslashsmall OEsmall Ogoneksmall Ringsmall Scaronsmall Tildesmall
  F6FF Zcaronsmall
  F721 exclamsmall
  F724 dollaroldstyle
  F726 ampersandsmall
  F730 zerooldstyle oneoldstyle twooldstyle threeoldstyle fouroldstyle fiveoldstyle sixoldstyle
  F737 sevenoldstyle eightoldstyle nineoldstyle
  F73F questionsmall
  F760 Gravesmall Asmall Bsmall Csmall Dsmall Esmall Fsmall Gsmall Hsmall Ismall Jsmall Ksmall Lsmall
  F76D Msmall Nsmall Osmall Psmall Qsmall Rsmall Ssmall Tsmall Usmall Vsmall Wsmall Xsmall Ysmall Zsmall
  F7A1 exclamdownsmall centoldstyle
  F7A8 Dieresissmall
  F7AF Macronsmall
  F7B4 Acutesmall
  F7B8 Cedillasmall
  F7BF questiondownsmall
  F7E0 Agravesmall Aacutesmall Acircumflexsmall Atildesmall Adieresissmall Aringsmall AEsmall
  F7E7 Ccedillasmall Egravesmall Eacutesmall Ecircumflexsmall Edieresissmall Igravesmall Iacutesmall
  F7EE Icircumflexsmall Idieresissmall Ethsmall Ntildesmall Ogravesmall Oacutesmall Ocircumflexsmall
  F7F5 Otildesmall Odieresissmall
  F7F8 Oslashsmall Ugravesmall Uacutesmall Ucircumflexsmall Udieresissmall Yacutesmall Thornsmall
  F7FF Ydieresissmall
  F8E5 radicalex arrowvertex arrowhorizex registersans copyrightsans trademarksans parenlefttp
  F8EC parenleftex parenleftbt bracketlefttp bracketleftex bracketleftbt bracelefttp braceleftmid
  F8F3 braceleftbt braceex integralex parenrighttp parenrightex parenrightbt bracketrighttp
  F8FA bracketrightex bracketrightbt bracerighttp bracerightmid bracerightbt
  FB00 ff fi fl ffi ffl
`);

// ITC Zapf Dingbats Glyph List.
names(`
  2192 a161
  2194 a163 a164
  2460 a120 a121 a122 a123 a124 a125 a126 a127 a128 a129
  25A0 a73
  25B2 a76
  25BC a77
  25C6 a78
  25CF a71
  25D7 a81
  2605 a35
  260E a4
  261B a11
  261E a12
  2660 a109
  2663 a112
  2665 a110 a111
  2701 a1 a2 a202 a3
  2706 a5 a119 a118 a117
  270C a13 a14 a15 a16 a105 a17 a18 a19 a20 a21 a22 a23 a24 a25 a26 a27 a28 a6 a7 a8 a9 a10 a29 a30 a31
  2725 a32 a33 a34
  2729 a36 a37 a38 a39 a40 a41 a42 a43 a44 a45 a46 a47 a48 a49 a50 a51 a52 a53 a54 a55 a56 a57 a58 a59
  2741 a60 a61 a62 a63 a64 a65 a66 a67 a68 a69 a70
  274D a72
  274F a74 a203 a75 a204
  2756 a79
  2758 a82 a83 a84 a97 a98 a99 a100
  2761 a101 a102 a103 a104 a106 a107 a108 a89 a90 a93 a94 a91 a92 a205 a85 a206 a86 a87 a88 a95 a96 a130
  2777 a131 a132 a133 a134 a135 a136 a137 a138 a139 a140 a141 a142 a143 a144 a145 a146 a147 a148 a149
  278A a150 a151 a152 a153 a154 a155 a156 a157 a158 a159 a160
  2798 a196 a165 a192 a166 a167 a168 a169 a170 a171 a172 a173 a162 a174 a175 a176 a177 a178 a179 a193
  27AB a180 a199 a181 a200 a182
  27B1 a201 a183 a184 a197 a185 a194 a198 a186 a195 a187 a188 a189 a190 a191
`);

function scalar(code: number): boolean {
  return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

export function unicodeOfGlyphName(name: string): number | undefined {
  const end = name.search(/[._]/);
  const base = end === -1 ? name : name.slice(0, end);
  const known = codes.get(base);
  if (known !== undefined) return known;
  if (/^u[0-9A-F]{4,6}$/.test(base)) {
    const code = parseInt(base.slice(1), 16);
    return scalar(code) ? code : undefined;
  }
  if (!base.startsWith('uni') || base.length < 7 || base.length % 4 !== 3) return undefined;
  for (let i = 3; i < base.length; i += 4) {
    const group = base.slice(i, i + 4);
    if (!/^[0-9A-F]{4}$/.test(group) || !scalar(parseInt(group, 16))) return undefined;
  }
  return parseInt(base.slice(3, 7), 16);
}

export function glyphNameOfUnicode(code: number): string | undefined {
  return preferred.get(code);
}
