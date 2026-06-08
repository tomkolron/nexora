export const getUserId = (): number => {
  if (typeof window === 'undefined') {
    throw new Error('User not logged in');
  }
  
  const userId = localStorage.getItem('userId');
  if (!userId) {
    // Redirect to login page if user is not authenticated
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
    throw new Error('User not logged in');
  }
  return parseInt(userId, 10);
};

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

if (!API_BASE_URL) {
  throw new Error('NEXT_PUBLIC_API_URL is not defined in environment variables');
}

export const api = {
  async get<T>(endpoint: string, params?: Record<string, string>): Promise<T> {
    try {
      const userId = getUserId();
      const queryString = params ? `?${new URLSearchParams({ ...params, user_id: userId.toString() })}` : `?user_id=${userId}`;
      const response = await fetch(`${API_BASE_URL}${endpoint}${queryString}`);
      if (!response.ok) {
        if (response.status === 401) {
          // Clear user ID and redirect to login on unauthorized
          localStorage.removeItem('userId');
          if (typeof window !== 'undefined') {
            window.location.href = '/login';
          }
        }
        throw new Error(`API call failed: ${response.statusText}`);
      }
      return response.json();
    } catch (error) {
      if (error instanceof Error && error.message === 'User not logged in') {
        throw error;
      }
      throw new Error(`API call failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  },

  async post<T>(endpoint: string, data: any): Promise<T> {
    try {
      const userId = getUserId();
      const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ...data, user_id: userId }),
      });
      if (!response.ok) {
        if (response.status === 401) {
          // Clear user ID and redirect to login on unauthorized
          localStorage.removeItem('userId');
          if (typeof window !== 'undefined') {
            window.location.href = '/login';
          }
        }
        throw new Error(`API call failed: ${response.statusText}`);
      }
      return response.json();
    } catch (error) {
      if (error instanceof Error && error.message === 'User not logged in') {
        throw error;
      }
      throw new Error(`API call failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  },

  async delete(endpoint: string, id: number): Promise<void> {
    try {
      const userId = getUserId();
      const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id, user_id: userId }),
      });
      if (!response.ok) {
        if (response.status === 401) {
          // Clear user ID and redirect to login on unauthorized
          localStorage.removeItem('userId');
          if (typeof window !== 'undefined') {
            window.location.href = '/login';
          }
        }
        throw new Error(`API call failed: ${response.statusText}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'User not logged in') {
        throw error;
      }
      throw new Error(`API call failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  },
}; 