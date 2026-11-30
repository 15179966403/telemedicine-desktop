// API Key 的本机保护存储
//
// Windows 上使用 DPAPI（按当前 Windows 登录账号加密）：只有这台电脑上的当前用户能解密，
// 数据库文件被拷走，或者被同一台电脑上的别的账号读取，都拿不到明文。
// 其他系统没有等价的系统接口，退回只做混淆的旧格式；界面文案会如实说明是哪一种。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};

/// DPAPI 密文的标识前缀。没有这个前缀的是旧版的混淆格式。
const DPAPI_PREFIX: &str = "dpapi:v1:";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyProtection {
    /// Windows DPAPI，按当前登录账号加密
    WindowsDpapi,
    /// 仅混淆，没有加密
    Obfuscated,
}

/// 当前系统实际使用的保护方式
pub fn current_key_protection() -> KeyProtection {
    if cfg!(windows) {
        KeyProtection::WindowsDpapi
    } else {
        KeyProtection::Obfuscated
    }
}

/// 把明文变成可入库的字符串
pub fn protect_secret(plain: &str) -> Result<String, String> {
    if plain.is_empty() {
        return Err("要保存的内容为空".to_string());
    }

    #[cfg(windows)]
    {
        let encrypted = dpapi::protect(plain.as_bytes())?;
        Ok(format!("{DPAPI_PREFIX}{}", STANDARD.encode(encrypted)))
    }

    #[cfg(not(windows))]
    {
        Ok(mask_legacy(plain))
    }
}

/// 把入库的字符串还原成明文。兼容旧版的混淆格式。
pub fn unprotect_secret(stored: &str) -> Result<String, String> {
    let trimmed = stored.trim();
    if trimmed.is_empty() {
        return Err("没有保存过的内容".to_string());
    }

    if let Some(encoded) = trimmed.strip_prefix(DPAPI_PREFIX) {
        #[cfg(windows)]
        {
            let bytes = STANDARD
                .decode(encoded)
                .map_err(|e| format!("已保存内容的编码无法解析: {}", e))?;
            let plain = dpapi::unprotect(&bytes)?;
            String::from_utf8(plain).map_err(|e| format!("解密后的内容不是有效文本: {}", e).into())
        }

        #[cfg(not(windows))]
        {
            let _ = encoded;
            Err("这份内容是由 Windows 账号加密保存的，当前系统无法解密，请重新输入".to_string())
        }
    } else {
        unmask_legacy(trimmed)
    }
}

/// 入库的字符串是不是 DPAPI 密文
pub fn is_dpapi_protected(stored: &str) -> bool {
    stored.trim().starts_with(DPAPI_PREFIX)
}

// ---------------------------------------------------------------------------
// 旧版格式：Base64 之后和一个固定常量异或。只是混淆，不是加密。
// 其他系统仍在使用；Windows 上只用于读取旧数据。
// ---------------------------------------------------------------------------

const LEGACY_SALT: &[u8; 16] = b"TelemedSecureKey";

// Windows 上只在单元测试里用到旧格式的生成函数（正式环境读取旧数据后就会升级成系统加密）
#[cfg_attr(windows, allow(dead_code))]
pub fn mask_legacy(input: &str) -> String {
    let b64 = STANDARD.encode(input.as_bytes());
    let xored: Vec<u8> = b64
        .bytes()
        .enumerate()
        .map(|(i, byte)| byte ^ LEGACY_SALT[i % LEGACY_SALT.len()])
        .collect();
    STANDARD.encode(xored)
}

pub fn unmask_legacy(input: &str) -> Result<String, String> {
    let decode = |text: &str| STANDARD.decode(text).map_err(|e| format!("Base64 解码失败: {}", e));
    let xor_back = |bytes: Vec<u8>| -> Vec<u8> {
        bytes
            .into_iter()
            .enumerate()
            .map(|(i, byte)| byte ^ LEGACY_SALT[i % LEGACY_SALT.len()])
            .collect()
    };

    let outer = decode(input)?;
    let inner = String::from_utf8(xor_back(outer))
        .map_err(|_| "已保存的内容不是旧版格式，也无法解密".to_string())?;
    let plain = decode(&inner)?;
    String::from_utf8(plain).map_err(|_| "已保存的内容无法还原为文本".to_string())
}

/// Windows DPAPI 封装（CryptProtectData / CryptUnprotectData）
#[cfg(windows)]
mod dpapi {
    use super::LEGACY_SALT;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    /// 不弹出任何系统对话框
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    /// 附加熵：别的程序即使同样调用 DPAPI，也解不出这份密文
    const ENTROPY: &[u8] = LEGACY_SALT;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const DataBlob,
            data_description: *const u16,
            optional_entropy: *const DataBlob,
            reserved: *mut core::ffi::c_void,
            prompt_struct: *const core::ffi::c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            data_in: *const DataBlob,
            data_description_out: *mut *mut u16,
            optional_entropy: *const DataBlob,
            reserved: *mut core::ffi::c_void,
            prompt_struct: *const core::ffi::c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(memory: *mut core::ffi::c_void) -> *mut core::ffi::c_void;
    }

    fn blob(bytes: &[u8]) -> DataBlob {
        DataBlob {
            cb_data: bytes.len() as u32,
            pb_data: bytes.as_ptr() as *mut u8,
        }
    }

    /// 系统分配的输出缓冲区用完必须释放
    struct OwnedBlob(DataBlob);

    impl OwnedBlob {
        fn bytes(&self) -> Vec<u8> {
            if self.0.cb_data == 0 || self.0.pb_data.is_null() {
                return Vec::new();
            }
            // SAFETY: 调用成功后，pb_data 指向系统分配的 cb_data 字节
            unsafe { std::slice::from_raw_parts(self.0.pb_data, self.0.cb_data as usize).to_vec() }
        }
    }

    impl Drop for OwnedBlob {
        fn drop(&mut self) {
            if !self.0.pb_data.is_null() {
                // SAFETY: 这块内存由 CryptProtectData / CryptUnprotectData 分配，约定用 LocalFree 释放
                unsafe { LocalFree(self.0.pb_data as *mut core::ffi::c_void) };
            }
        }
    }

    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(plain);
        let entropy = blob(ENTROPY);
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: core::ptr::null_mut(),
        };
        // SAFETY: 输入缓冲区在调用期间有效；保留参数按文档要求传空
        let ok = unsafe {
            CryptProtectData(
                &input,
                core::ptr::null(),
                &entropy,
                core::ptr::null_mut(),
                core::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!(
                "DPAPI 加密失败: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(OwnedBlob(output).bytes())
    }

    pub fn unprotect(encrypted: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(encrypted);
        let entropy = blob(ENTROPY);
        let mut output = DataBlob {
            cb_data: 0,
            pb_data: core::ptr::null_mut(),
        };
        // CryptUnprotectData 会额外返回一段描述字符串，同样需要 LocalFree 释放
        let mut description: *mut u16 = core::ptr::null_mut();
        // SAFETY: 输入缓冲区在调用期间有效；输出指针由系统写入
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                &mut description,
                &entropy,
                core::ptr::null_mut(),
                core::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(format!(
                "DPAPI 解密失败: {}",
                std::io::Error::last_os_error()
            ));
        }
        let plain = OwnedBlob(output).bytes();
        if !description.is_null() {
            // SAFETY: 描述字符串由系统分配，约定用 LocalFree 释放
            unsafe { LocalFree(description as *mut core::ffi::c_void) };
        }
        Ok(plain)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protect_then_unprotect_round_trip() {
        let plain = "sk-0123456789abcdef-测试-Key";

        let stored = protect_secret(plain).unwrap();

        assert_ne!(stored, plain);
        assert!(!stored.contains(plain));
        assert_eq!(unprotect_secret(&stored).unwrap(), plain);
    }

    #[test]
    fn empty_value_is_rejected() {
        assert!(protect_secret("").is_err());
        assert!(unprotect_secret("  ").is_err());
    }

    #[test]
    fn legacy_format_can_still_be_read() {
        let legacy = mask_legacy("sk-legacy-key");

        assert!(!is_dpapi_protected(&legacy));
        assert_eq!(unprotect_secret(&legacy).unwrap(), "sk-legacy-key");
    }

    #[test]
    fn tampered_value_does_not_crash() {
        let stored = protect_secret("sk-original").unwrap();
        let tampered = format!("{}{}", &stored[..stored.len() - 2], "AA");

        assert!(unprotect_secret(&tampered).is_err());
        assert!(unprotect_secret("dpapi:v1:not-base64!!").is_err());
        assert!(unprotect_secret("dpapi:v1:AAAA").is_err());
    }

    #[test]
    fn windows_uses_dpapi_with_the_documented_protection() {
        let stored = protect_secret("sk-check-format").unwrap();

        if cfg!(windows) {
            assert_eq!(current_key_protection(), KeyProtection::WindowsDpapi);
            assert!(is_dpapi_protected(&stored), "{stored}");
        } else {
            assert_eq!(current_key_protection(), KeyProtection::Obfuscated);
            assert!(!is_dpapi_protected(&stored));
        }
    }
}
