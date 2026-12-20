package app.unbound.bridge;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "UnboundBridge")
public class UnboundBridgePlugin extends Plugin {
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "app.unbound.story.vault.master";
    private static final String PREFS_NAME = "app.unbound.story.vault.prefs";
    private static final String AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_LENGTH = 12;
    private static final int GCM_TAG_BITS = 128;

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, ActiveStream> activeStreams = new ConcurrentHashMap<>();

    private static final class ActiveStream {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile HttpURLConnection connection;
        volatile Future<?> future;
    }

    @PluginMethod
    public void startStream(PluginCall call) {
        String streamId = call.getString("streamId");
        String urlString = call.getString("url");
        if (streamId == null || streamId.isEmpty()) {
            call.reject("Missing streamId");
            return;
        }
        if (urlString == null || urlString.isEmpty()) {
            call.reject("Missing url");
            return;
        }

        String method = call.getString("method", "GET").toUpperCase();
        JSObject headers = call.getObject("headers", new JSObject());
        String body = call.getString("body");
        Integer timeoutMsObj = call.getInt("timeoutMs", 300000);
        int timeoutMs = Math.max(5000, timeoutMsObj != null ? timeoutMsObj : 300000);

        ActiveStream stream = new ActiveStream();
        ActiveStream previous = activeStreams.put(streamId, stream);
        if (previous != null) {
            cancelStream(previous);
        }

        stream.future = executor.submit(() -> runStream(streamId, urlString, method, headers, body, timeoutMs, stream));

        JSObject result = new JSObject();
        result.put("streamId", streamId);
        call.resolve(result);
    }

    @PluginMethod
    public void abortStream(PluginCall call) {
        String streamId = call.getString("streamId");
        if (streamId != null && !streamId.isEmpty()) {
            ActiveStream stream = activeStreams.remove(streamId);
            if (stream != null) {
                cancelStream(stream);
            }
        }
        call.resolve();
    }

    private void cancelStream(ActiveStream stream) {
        stream.cancelled.set(true);
        HttpURLConnection conn = stream.connection;
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
            }
        }
        Future<?> future = stream.future;
        if (future != null) {
            future.cancel(true);
        }
    }

    private void runStream(
        String streamId,
        String urlString,
        String method,
        JSObject headers,
        String body,
        int timeoutMs,
        ActiveStream stream
    ) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(urlString);
            connection = (HttpURLConnection) url.openConnection();
            stream.connection = connection;
            connection.setRequestMethod(method);
            connection.setConnectTimeout(Math.min(timeoutMs, 30000));
            connection.setReadTimeout(timeoutMs);
            connection.setUseCaches(false);
            connection.setInstanceFollowRedirects(false);
            connection.setDoInput(true);

            Iterator<String> headerKeys = headers.keys();
            while (headerKeys.hasNext()) {
                String key = headerKeys.next();
                String value = headers.getString(key);
                if (value != null) {
                    connection.setRequestProperty(key, value);
                }
            }

            if (body != null) {
                byte[] bodyBytes = body.getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bodyBytes.length);
                try (OutputStream os = connection.getOutputStream()) {
                    os.write(bodyBytes);
                    os.flush();
                }
            }

            int status = connection.getResponseCode();
            JSObject respHeaders = new JSObject();
            Map<String, List<String>> rawHeaders = connection.getHeaderFields();
            if (rawHeaders != null) {
                for (Map.Entry<String, List<String>> entry : rawHeaders.entrySet()) {
                    if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isEmpty()) {
                        respHeaders.put(entry.getKey().toLowerCase(), String.join(", ", entry.getValue()));
                    }
                }
            }

            JSObject openEvent = new JSObject();
            openEvent.put("streamId", streamId);
            openEvent.put("status", status);
            openEvent.put("headers", respHeaders);
            notifyListeners("streamOpen", openEvent);

            InputStream inputStream = (status >= 200 && status < 400)
                ? connection.getInputStream()
                : connection.getErrorStream();

            if (inputStream != null) {
                CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPLACE)
                    .onUnmappableCharacter(CodingErrorAction.REPLACE);
                byte[] readBuf = new byte[4096];
                ByteBuffer carry = ByteBuffer.allocate(8192);
                CharBuffer outChars = CharBuffer.allocate(8192);

                try (InputStream in = inputStream) {
                    int n;
                    while (!stream.cancelled.get() && (n = in.read(readBuf)) != -1) {
                        if (n == 0) continue;
                        if (carry.remaining() < n) {
                            ByteBuffer expanded = ByteBuffer.allocate(carry.position() + n + 1024);
                            carry.flip();
                            expanded.put(carry);
                            carry = expanded;
                        }
                        carry.put(readBuf, 0, n);
                        carry.flip();

                        StringBuilder chunkText = new StringBuilder();
                        while (carry.hasRemaining()) {
                            outChars.clear();
                            var res = decoder.decode(carry, outChars, false);
                            outChars.flip();
                            chunkText.append(outChars);
                            if (res.isUnderflow()) break;
                        }
                        carry.compact();

                        if (chunkText.length() > 0) {
                            JSObject chunkEvent = new JSObject();
                            chunkEvent.put("streamId", streamId);
                            chunkEvent.put("chunk", chunkText.toString());
                            notifyListeners("streamChunk", chunkEvent);
                        }
                    }

                    if (!stream.cancelled.get()) {
                        carry.flip();
                        outChars.clear();
                        decoder.decode(carry, outChars, true);
                        decoder.flush(outChars);
                        outChars.flip();
                        if (outChars.hasRemaining()) {
                            JSObject tailEvent = new JSObject();
                            tailEvent.put("streamId", streamId);
                            tailEvent.put("chunk", outChars.toString());
                            notifyListeners("streamChunk", tailEvent);
                        }
                    }
                }
            }

            JSObject doneEvent = new JSObject();
            doneEvent.put("streamId", streamId);
            notifyListeners("streamDone", doneEvent);
        } catch (Exception ex) {
            if (stream.cancelled.get()) {
                JSObject doneEvent = new JSObject();
                doneEvent.put("streamId", streamId);
                notifyListeners("streamDone", doneEvent);
            } else {
                JSObject errorEvent = new JSObject();
                errorEvent.put("streamId", streamId);
                errorEvent.put("message", ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName());
                notifyListeners("streamError", errorEvent);
            }
        } finally {
            activeStreams.remove(streamId, stream);
            if (connection != null) {
                try {
                    connection.disconnect();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private SecretKey getOrCreateMasterKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
        keyStore.load(null);
        KeyStore.Entry existing = keyStore.getEntry(KEY_ALIAS, null);
        if (existing instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) existing).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        generator.init(spec);
        return generator.generateKey();
    }

    private SharedPreferences getVaultPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void vaultInfo(PluginCall call) {
        JSObject info = new JSObject();
        info.put("backend", "android-keystore");
        info.put("hardwareBacked", true);
        call.resolve(info);
    }

    @PluginMethod
    public void vaultSet(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || key.isEmpty() || value == null) {
            call.reject("Missing key or value");
            return;
        }
        try {
            SecretKey masterKey = getOrCreateMasterKey();
            Cipher cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, masterKey);
            byte[] iv = cipher.getIV();
            byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] combined = new byte[iv.length + ciphertext.length];
            System.arraycopy(iv, 0, combined, 0, iv.length);
            System.arraycopy(ciphertext, 0, combined, iv.length, ciphertext.length);
            String encoded = Base64.encodeToString(combined, Base64.NO_WRAP);
            getVaultPrefs().edit().putString(key, encoded).apply();
            call.resolve();
        } catch (Exception ex) {
            call.reject("AndroidKeyStore encrypt failed: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void vaultGet(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        try {
            String encoded = getVaultPrefs().getString(key, null);
            JSObject result = new JSObject();
            if (encoded == null) {
                result.put("value", JSObject.NULL);
                call.resolve(result);
                return;
            }
            byte[] combined = Base64.decode(encoded, Base64.NO_WRAP);
            if (combined.length <= GCM_IV_LENGTH) {
                call.reject("Corrupted secret entry");
                return;
            }
            byte[] iv = new byte[GCM_IV_LENGTH];
            byte[] ciphertext = new byte[combined.length - GCM_IV_LENGTH];
            System.arraycopy(combined, 0, iv, 0, GCM_IV_LENGTH);
            System.arraycopy(combined, GCM_IV_LENGTH, ciphertext, 0, ciphertext.length);

            SecretKey masterKey = getOrCreateMasterKey();
            Cipher cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, masterKey, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plain = cipher.doFinal(ciphertext);
            result.put("value", new String(plain, StandardCharsets.UTF_8));
            call.resolve(result);
        } catch (Exception ex) {
            call.reject("AndroidKeyStore decrypt failed: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void vaultDelete(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("Missing key");
            return;
        }
        getVaultPrefs().edit().remove(key).apply();
        call.resolve();
    }

    @PluginMethod
    public void vaultListKeys(PluginCall call) {
        Map<String, ?> all = getVaultPrefs().getAll();
        List<String> keys = new ArrayList<>(all.keySet());
        Collections.sort(keys);
        JSObject result = new JSObject();
        result.put("keys", new JSArray(keys));
        call.resolve(result);
    }
}
