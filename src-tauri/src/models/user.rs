use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginCredentials {
    #[serde(rename = "type")]
    pub login_type: LoginType,
    pub username: Option<String>,
    pub password: Option<String>,
    pub phone: Option<String>,
    #[serde(rename = "smsCode")]
    pub sms_code: Option<String>,
    #[serde(rename = "idCard")]
    pub id_card: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LoginType {
    Password,
    Sms,
    Realname,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthResult {
    pub token: String,
    pub user: serde_json::Value,
    pub expires_at: String,
}
