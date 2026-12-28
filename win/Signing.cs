using System.Security.Cryptography;
using System.Security.Cryptography.Pkcs;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

namespace PlanMark;

// Digital IDs (certificate + private key) from the Windows certificate store (Current User › Personal),
// and CMS signatures for PDF signing. An ID is known by its certificate's SHA-1 fingerprint, as on the Mac.
static class Signing
{
    static string MadeHerePath => Path.Combine(Paths.Roaming, "digital-ids.json"); // IDs PlanMark created or imported

    static List<string> MadeHere()
    {
        try { return JsonSerializer.Deserialize<List<string>>(File.ReadAllText(MadeHerePath)) ?? new(); } catch { return new(); }
    }

    static string Remember(X509Certificate2 cert)
    {
        var id = cert.Thumbprint.ToLowerInvariant();
        var ids = MadeHere();
        if (!ids.Contains(id))
        {
            ids.Add(id);
            Directory.CreateDirectory(Paths.Roaming);
            File.WriteAllText(MadeHerePath, JsonSerializer.Serialize(ids));
        }
        return id;
    }

    static X509Certificate2[] Identities()
    {
        using var store = new X509Store(StoreName.My, StoreLocation.CurrentUser);
        store.Open(OpenFlags.ReadOnly);
        return store.Certificates.Cast<X509Certificate2>().Where(c => c.HasPrivateKey).ToArray();
    }

    static string Part(string dn, string key)
    {
        foreach (var p in dn.Split(','))
        {
            var kv = p.Trim().Split('=', 2);
            if (kv.Length == 2 && kv[0].Equals(key, StringComparison.OrdinalIgnoreCase)) return kv[1].Trim('"');
        }
        return "";
    }

    static Dictionary<string, object> Info(X509Certificate2 c, List<string> made)
    {
        var id = c.Thumbprint.ToLowerInvariant();
        var name = c.GetNameInfo(X509NameType.SimpleName, false);
        var issuer = c.GetNameInfo(X509NameType.SimpleName, true);
        return new()
        {
            ["id"] = id, ["name"] = name ?? "", ["email"] = c.GetNameInfo(X509NameType.EmailName, false) ?? "",
            ["org"] = Part(c.Subject, "O"), ["issuer"] = string.IsNullOrEmpty(issuer) ? Part(c.Issuer, "O") : issuer,
            ["selfSigned"] = c.SubjectName.RawData.AsSpan().SequenceEqual(c.IssuerName.RawData),
            ["planmark"] = made.Contains(id),
            ["expires"] = (double)new DateTimeOffset(c.NotAfter).ToUnixTimeMilliseconds(),
        };
    }

    // Purposes that allow signing documents: any purpose, email (S/MIME), document signing, Adobe PDF signing.
    static readonly HashSet<string> SigningUses = new() { "2.5.29.37.0", "1.3.6.1.5.5.7.3.4", "1.3.6.1.4.1.311.10.3.12", "1.2.840.113583.1.1.5", "1.3.6.1.5.5.7.3.36" };

    // IDs that can sign: still valid, and allowed to make signatures.
    public static List<Dictionary<string, object>> List()
    {
        var made = MadeHere();
        var seen = new HashSet<string>();
        var now = DateTime.Now;
        var outList = new List<Dictionary<string, object>>();
        foreach (var c in Identities())
        {
            if (c.NotAfter < now || c.NotBefore > now) continue;
            var ku = c.Extensions.OfType<X509KeyUsageExtension>().FirstOrDefault();
            if (ku != null && (ku.KeyUsages & (X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.NonRepudiation)) == 0) continue;
            // Windows keeps sign-in certificates here too (work-account device certificates and the
            // like): only for logging in to networks, not for signing documents.
            var eku = c.Extensions.OfType<X509EnhancedKeyUsageExtension>().FirstOrDefault();
            if (eku != null && !eku.EnhancedKeyUsages.Cast<Oid>().Any(o => SigningUses.Contains(o.Value))) continue;
            if (c.Issuer.Contains("MS-Organization-", StringComparison.OrdinalIgnoreCase)) continue;
            var i = Info(c, made);
            if (string.IsNullOrEmpty(i["name"] as string) || !seen.Add((string)i["id"])) continue;
            outList.Add(i);
        }
        return outList;
    }

    static void AddToStore(X509Certificate2 cert)
    {
        using var store = new X509Store(StoreName.My, StoreLocation.CurrentUser);
        store.Open(OpenFlags.ReadWrite);
        store.Add(cert);
    }

    // Adds a .p12/.pfx (certificate and private key) to the Personal store.
    public static string Import(byte[] data, string password)
    {
        X509Certificate2Collection all;
        try
        {
            all = new X509Certificate2Collection();
            all.Import(data, password, X509KeyStorageFlags.PersistKeySet | X509KeyStorageFlags.UserKeySet);
        }
        catch (CryptographicException) { throw new HostError("That password isn't right for this digital ID."); }
        var cert = all.Cast<X509Certificate2>().FirstOrDefault(c => c.HasPrivateKey) ?? throw new HostError("The digital ID has no private key.");
        AddToStore(cert);
        return Remember(cert);
    }

    // A new self-signed ID, added to the Personal store.
    public static string Create(string name, string email, string org, int years)
    {
        static string Clean(string s) => System.Text.RegularExpressions.Regex.Replace(s ?? "", "[\"/\\\\=,+;<>#]", " ").Trim();
        var dn = new X500DistinguishedNameBuilder();
        dn.AddCommonName(Clean(name) is var n && n != "" ? n : Native.FullUserName());
        if (Clean(org) != "") dn.AddOrganizationName(Clean(org));
        if (Clean(email) != "") dn.AddEmailAddress(Clean(email));
        using var rsa = RSA.Create(2048);
        var req = new CertificateRequest(dn.Build(), rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.NonRepudiation, true));
        req.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(req.PublicKey, false));
        using var made = req.CreateSelfSigned(DateTimeOffset.Now.AddMinutes(-5), DateTimeOffset.Now.AddYears(Math.Max(1, years)));
        var pass = Guid.NewGuid().ToString();
        var pfx = made.Export(X509ContentType.Pfx, pass);
        var cert = new X509Certificate2(pfx, pass, X509KeyStorageFlags.PersistKeySet | X509KeyStorageFlags.UserKeySet);
        cert.FriendlyName = $"{Clean(name)} (PlanMark)";
        AddToStore(cert);
        return Remember(cert);
    }

    // A detached CMS signature (SHA-256, signing time, the signer's certificate chain) over `data`.
    public static byte[] Sign(byte[] data, string id)
    {
        var cert = Identities().FirstOrDefault(c => c.Thumbprint.Equals(id, StringComparison.OrdinalIgnoreCase))
                   ?? throw new HostError("That digital ID isn't in the Windows certificate store any more.");
        var cms = new SignedCms(new ContentInfo(data), detached: true);
        var signer = new CmsSigner(SubjectIdentifierType.IssuerAndSerialNumber, cert)
        {
            DigestAlgorithm = new Oid("2.16.840.1.101.3.4.2.1"), // SHA-256
            IncludeOption = X509IncludeOption.WholeChain,
        };
        signer.SignedAttributes.Add(new Pkcs9SigningTime(DateTime.Now));
        try { cms.ComputeSignature(signer, false); }
        catch (CryptographicException e) when (e.HResult == unchecked((int)0x800704C7)) { throw new HostError("Signing was cancelled."); }
        catch (CryptographicException e) { throw new HostError($"Couldn't sign ({e.Message})."); }
        return cms.Encode();
    }

    static X509Certificate2 Find(string id) => Identities().FirstOrDefault(c => c.Thumbprint.Equals(id, StringComparison.OrdinalIgnoreCase))
        ?? throw new HostError("That digital ID isn't in the Windows certificate store any more.");

    // The ID's certificate, then its chain up to (not including) the root, and its key type.
    public static Dictionary<string, object> Certs(string id)
    {
        var cert = Find(id);
        var list = new List<X509Certificate2> { cert };
        try
        {
            using var chain = new X509Chain();
            chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
            chain.Build(cert); // (trusted or not, it lists what it found)
            var found = chain.ChainElements.Cast<X509ChainElement>().Select(e => e.Certificate).ToList();
            // The root (self-signed) is left out: whoever checks has it already. A chain that stops short
            // of its root (one that's in Adobe's trust list but not this PC's) keeps every certificate it has.
            if (found.Count > 1 && found[^1].SubjectName.RawData.AsSpan().SequenceEqual(found[^1].IssuerName.RawData)) list = found.Take(found.Count - 1).ToList();
            else if (found.Count > 1) list = found;
        }
        catch { }
        using var ec = cert.GetECDsaPublicKey();
        return new() { ["certs"] = list.Select(c => Convert.ToBase64String(c.RawData)).ToList(), ["alg"] = ec != null ? "ec" : "rsa" };
    }

    // A signature (SHA-256; PKCS#1 v1.5 for RSA, DER for EC) over `data` with the ID's private key.
    public static byte[] SignRaw(byte[] data, string id)
    {
        var cert = Find(id);
        try
        {
            using (var rsa = cert.GetRSAPrivateKey())
                if (rsa != null) return rsa.SignData(data, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            using var ec = cert.GetECDsaPrivateKey() ?? throw new HostError("This digital ID's key can't sign.");
            return ec.SignData(data, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
        }
        catch (CryptographicException e) when (e.HResult == unchecked((int)0x800704C7)) { throw new HostError("Signing was cancelled."); }
        catch (CryptographicException e) { throw new HostError($"Couldn't sign ({e.Message})."); }
    }

    static readonly HttpClient tsaHttp = new() { Timeout = TimeSpan.FromSeconds(30) };

    // Sends a time stamp request (RFC 3161) and returns the server's answer. The answer is checked by
    // the page (it's signed by the server, so a plain http address is fine, as Acrobat uses too).
    public static async Task<byte[]> Timestamp(string url, byte[] request)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || (u.Scheme != "http" && u.Scheme != "https"))
            throw new HostError("The time stamp server's address should start with http:// or https://.");
        var body = new ByteArrayContent(request);
        body.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/timestamp-query");
        try
        {
            using var r = await tsaHttp.PostAsync(u, body);
            if (!r.IsSuccessStatusCode) throw new HostError($"The time stamp server answered with an error ({(int)r.StatusCode}).");
            return await r.Content.ReadAsByteArrayAsync();
        }
        catch (HttpRequestException e) { throw new HostError($"Couldn't reach the time stamp server ({e.Message})."); }
        catch (TaskCanceledException) { throw new HostError("The time stamp server didn't answer in time."); }
    }

    // Whether the first certificate (a time stamp authority's) chains, through the others, to a root
    // this PC trusts.
    public static bool Trusted(List<byte[]> certs)
    {
        if (certs.Count == 0) return false;
        try
        {
            var all = certs.Select(c => new X509Certificate2(c)).ToList();
            using var chain = new X509Chain();
            chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
            chain.ChainPolicy.ExtraStore.AddRange(all.Skip(1).ToArray());
            return chain.Build(all[0]);
        }
        catch { return false; }
    }

    // Is the signature intact for these bytes, and is the signer's certificate trusted by this PC?
    public static Dictionary<string, object> Verify(byte[] data, byte[] cmsBytes)
    {
        var cms = new SignedCms(new ContentInfo(data), detached: true);
        try { cms.Decode(cmsBytes); } catch { return new() { ["intact"] = false, ["error"] = "Couldn't read the signature" }; }
        // A signature carrying its own content would be checked against that, not this PDF's bytes.
        if (!cms.Detached) return new() { ["intact"] = false, ["error"] = "The signature isn't over this document's content" };
        if (cms.SignerInfos.Count == 0) return new() { ["intact"] = false, ["error"] = "The signature is damaged" };
        var si = cms.SignerInfos[0];
        var r = new Dictionary<string, object>();
        try { si.CheckSignature(true); r["intact"] = true; }
        catch (CryptographicException) { r["intact"] = false; r["error"] = "The document was changed after it was signed"; }
        var cert = si.Certificate;
        if (cert != null)
        {
            var i = Info(cert, new());
            foreach (var k in new[] { "email", "org", "issuer", "expires", "selfSigned" }) r[k] = i[k];
            r["signer"] = i["name"];
            // Trusted: the chain reaches a root this PC trusts, and no certificate in it is revoked
            // (asked online, briefly). If revocation can't be checked just now, it's still trusted
            // but says so; a revoked ID isn't.
            using var chain = new X509Chain();
            chain.ChainPolicy.RevocationMode = X509RevocationMode.Online;
            chain.ChainPolicy.RevocationFlag = X509RevocationFlag.ExcludeRoot;
            chain.ChainPolicy.UrlRetrievalTimeout = TimeSpan.FromSeconds(8);
            chain.ChainPolicy.ExtraStore.AddRange(cms.Certificates);
            try
            {
                var ok = chain.Build(cert);
                var flags = chain.ChainStatus.Aggregate(X509ChainStatusFlags.NoError, (f, st) => f | st.Status);
                var unknown = X509ChainStatusFlags.RevocationStatusUnknown | X509ChainStatusFlags.OfflineRevocation;
                if ((flags & X509ChainStatusFlags.Revoked) != 0) { r["trusted"] = false; r["revoked"] = true; }
                else if (!ok && (flags & ~unknown) == X509ChainStatusFlags.NoError) { r["trusted"] = true; r["revocationUnknown"] = true; }
                else r["trusted"] = ok;
            }
            catch { r["trusted"] = false; }
        }
        else r["trusted"] = false;
        foreach (var a in si.SignedAttributes)
            if (a.Oid.Value == "1.2.840.113549.1.9.5" && a.Values.Count > 0)
                try
                {
                    var t = new Pkcs9SigningTime(a.Values[0].RawData);
                    r["time"] = (double)new DateTimeOffset(DateTime.SpecifyKind(t.SigningTime.ToUniversalTime(), DateTimeKind.Utc)).ToUnixTimeMilliseconds();
                }
                catch { }
        return r;
    }
}
