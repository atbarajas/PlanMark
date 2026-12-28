// Building a PAdES signature (SubFilter ETSI.CAdES.detached, PAdES baseline B-B; B-T with a time
// stamp), the kind Acrobat makes by default and Bluebeam, Foxit and Open PDF Studio check.
//
// It differs from the older adbe.pkcs7.detached in what the digital ID signs: a "signing
// certificate" attribute ties the signature to the exact certificate, and there's no signing time
// inside it (the time is the signature's /M, or better a time stamp). The apps' own CMS functions
// can't add that attribute on the Mac, so the signature is built here and the app only signs these
// attributes with the digital ID's key (and hands back the certificates), on Mac and Windows alike.
import { der } from './tsa.js';

const { enc, oidBytes, certParts } = der;
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', data));
const SHA256 = () => enc(0x30, oidBytes('2.16.840.1.101.3.4.2.1')); // (no parameters, as RFC 5754 says)
const ID_DATA = '1.2.840.113549.1.7.1';

// DER sorts a SET OF by its members' encodings.
function sortDer(items) {
  return [...items].sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
  });
}
const attr = (oid, value) => enc(0x30, oidBytes(oid), enc(0x31, value));

// The signed attributes for the signed bytes `data` and the signer's certificate (DER): what the
// digital ID signs is toSign (the attributes as a SET); attrs go into the signature.
export async function padesAttributes(data, cert) {
  const c = certParts(cert);
  const essCertIdV2 = enc(0x30,
    enc(0x04, await sha256(cert)), // (SHA-256, the default, so no algorithm is written)
    enc(0x30, enc(0x30, enc(0xa4, c.issuer)), c.serial));
  const attrs = sortDer([
    attr('1.2.840.113549.1.9.3', oidBytes(ID_DATA)), // content type: data
    attr('1.2.840.113549.1.9.4', enc(0x04, await sha256(data))), // message digest
    attr('1.2.840.113549.1.9.16.2.47', enc(0x30, enc(0x30, essCertIdV2))), // signing certificate v2
  ]);
  return { toSign: enc(0x31, ...attrs), attrs };
}
// The whole signature (CMS SignedData, DER), from the attributes, the key's signature over toSign,
// the key type ('rsa' or 'ec') and the certificates (the signer's first, then its chain).
export function padesSignature({ attrs, signature, alg, certs }) {
  const [leaf] = certs;
  const c = certParts(leaf);
  const sigAlg = alg === 'ec' ? enc(0x30, oidBytes('1.2.840.10045.4.3.2')) : enc(0x30, oidBytes('1.2.840.113549.1.1.1'), Uint8Array.of(5, 0));
  const signerInfo = enc(0x30,
    enc(0x02, Uint8Array.of(1)),
    enc(0x30, c.issuer, c.serial),
    SHA256(),
    enc(0xa0, ...attrs),
    sigAlg,
    enc(0x04, signature));
  const signedData = enc(0x30,
    enc(0x02, Uint8Array.of(1)),
    enc(0x31, SHA256()),
    enc(0x30, oidBytes(ID_DATA)),
    enc(0xa0, ...sortDer(certs)), // (a SET: sorted, for strict DER)
    enc(0x31, signerInfo));
  return enc(0x30, oidBytes('1.2.840.113549.1.7.2'), enc(0xa0, signedData));
}

// Signs `data` (the PDF's signed bytes) as PAdES with a digital ID whose certificates and key type
// are `id` ({ certs: [DER...], alg }): signRaw(toSign) asks the app to sign with the ID's key and
// returns the signature's bytes, or null if cancelled. Returns the CMS, or null.
export async function padesSign(data, id, signRaw) {
  const { toSign, attrs } = await padesAttributes(data, id.certs[0]);
  const signature = await signRaw(toSign);
  if (!signature) return null;
  return padesSignature({ attrs, signature, alg: id.alg, certs: id.certs });
}
