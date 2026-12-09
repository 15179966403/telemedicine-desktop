use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::{Duration, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use crate::database::connection::try_get_database;
use crate::models::{AuthResult, LoginCredentials, LoginType};

#[derive(Debug, Serialize, Deserialize)]
struct JwtClaims {
    sub: String,
    username: String,
    exp: i64,
    iat: i64,
    role: String,
}

fn encode_token(user_id: &str, username: &str, role: &str) -> Result<String, String> {
    let now = Utc::now();
    let claims = JwtClaims {
        sub: user_id.to_string(),
        username: username.to_string(),
        exp: (now + Duration::hours(8)).timestamp(),
        iat: now.timestamp(),
        role: role.to_string(),
    };
    let json = serde_json::to_string(&claims).map_err(|e| e.to_string())?;
    Ok(format!("jwt.{}", STANDARD.encode(json)))
}

fn decode_token(token: &str) -> Result<JwtClaims, String> {
    let encoded = token.strip_prefix("jwt.").ok_or_else(|| "Invalid token format".to_string())?;
    let decoded = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
    let json = String::from_utf8(decoded).map_err(|e| e.to_string())?;
    serde_json::from_str(&json).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn auth_login(credentials: LoginCredentials) -> Result<AuthResult, String> {
    let expires_at = (Utc::now() + Duration::hours(8)).to_rfc3339();
    match credentials.login_type {
        LoginType::Password => {
            let username = credentials.username.as_deref().unwrap_or("");
            let password = credentials.password.as_deref().unwrap_or("");
            if username == "doctor" && password == "123456" {
                let token = encode_token("1", username, "doctor")?;
                Ok(AuthResult {
                    token,
                    user: serde_json::json!({
                        "id": "1",
                        "username": username,
                        "name": "张医生",
                        "role": "doctor",
                        "department": "内科",
                        "title": "主治医师"
                    }),
                    expires_at,
                })
            } else {
                Err("用户名或密码错误".to_string())
            }
        }
        LoginType::Sms => {
            let phone = credentials.phone.as_deref().unwrap_or("");
            let sms_code = credentials.sms_code.as_deref().unwrap_or("");
            if phone == "13800138000" && sms_code == "123456" {
                let username = format!("user_{}", &phone[7..]);
                let token = encode_token("2", &username, "doctor")?;
                Ok(AuthResult {
                    token,
                    user: serde_json::json!({
                        "id": "2",
                        "username": username,
                        "name": "李医生",
                        "role": "doctor",
                        "department": "外科",
                        "title": "副主任医师"
                    }),
                    expires_at,
                })
            } else {
                Err("手机号或验证码错误".to_string())
            }
        }
        LoginType::Realname => {
            let id_card = credentials.id_card.as_deref().unwrap_or("");
            if id_card.len() == 18 {
                let username = format!("realname_{}", &id_card[14..18]);
                let token = encode_token("3", &username, "doctor")?;
                Ok(AuthResult {
                    token,
                    user: serde_json::json!({
                        "id": "3",
                        "username": username,
                        "name": "王医生",
                        "role": "doctor",
                        "department": "儿科",
                        "title": "主任医师"
                    }),
                    expires_at,
                })
            } else {
                Err("身份证号格式错误".to_string())
            }
        }
    }
}

#[tauri::command]
pub async fn auth_logout(_token: Option<String>) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn auth_refresh_token(current_token: String) -> Result<String, String> {
    let claims = decode_token(&current_token)?;
    if claims.exp - Utc::now().timestamp() > 3600 {
        return Err("Token 尚未到刷新时间".to_string());
    }
    encode_token(&claims.sub, &claims.username, &claims.role)
}

#[tauri::command]
pub async fn auth_validate_session(token: String) -> Result<bool, String> {
    Ok(decode_token(&token).map(|c| c.exp > Utc::now().timestamp()).unwrap_or(false))
}

#[tauri::command]
pub async fn auth_save_session(
    token: String,
    user: serde_json::Value,
    expires_at: String,
) -> Result<(), String> {
    let user_id = if let Some(id_str) = user["id"].as_str() {
        id_str.to_string()
    } else if let Some(id_num) = user["id"].as_i64() {
        id_num.to_string()
    } else if let Some(uid_num) = user["userId"].as_i64() {
        uid_num.to_string()
    } else if let Some(uid_str) = user["userId"].as_str() {
        uid_str.to_string()
    } else {
        "user-0".to_string()
    };

    let username = user["username"].as_str().unwrap_or("").to_string();
    let now = Utc::now().to_rfc3339();
    let expires = chrono::DateTime::parse_from_rfc3339(&expires_at)
        .map(|dt| dt.with_timezone(&Utc).to_rfc3339())
        .unwrap_or_else(|_| (Utc::now() + Duration::hours(8)).to_rfc3339());

    if let Ok(db) = try_get_database() {
        let conn_arc = db.get_connection();
        if let Ok(conn) = conn_arc.lock() {
            let _ = conn.execute(
                "INSERT INTO users (id, username, encrypted_token, last_login, session_expires, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?4, ?4)
                 ON CONFLICT(id) DO UPDATE SET
                   encrypted_token = excluded.encrypted_token,
                   last_login = excluded.last_login,
                   session_expires = excluded.session_expires,
                   updated_at = excluded.updated_at",
                params![user_id, username, token, now, expires],
            );
        };
    }
    Ok(())
}
