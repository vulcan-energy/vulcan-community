// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: Apache-2.0

use std::fmt;

#[derive(Debug, Clone)]
pub struct ParseError {
    pub code: String,
    pub message: String,
    pub line_number: usize,
    #[allow(dead_code)]
    pub section: Option<String>,
    #[allow(dead_code)]
    pub field: Option<String>,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The message is a whole sentence for the person; the line comes first so it reads "Line 4: …".
        write!(
            f,
            "[{}] Line {}: {}",
            self.code, self.line_number, self.message
        )
    }
}

impl std::error::Error for ParseError {}
